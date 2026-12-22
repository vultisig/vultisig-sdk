import { Buffer } from 'buffer'
import { KeygenSession, Keyshare } from '@vultisig/lib-mldsa/vs_wasm'
import { base64Encode } from '@vultisig/lib-utils/base64Encode'

import { getKeygenThreshold } from '../getKeygenThreshold'
import { getMessageHash } from '../getMessageHash'
import { deleteMpcRelayMessage } from '../message/relay/delete'
import { getMpcRelayMessages } from '../message/relay/get'
import { runMpcRelayProcessing, sendMpcRelayMessages } from '../message/relay/send'
import { fromMpcServerMessage, toMpcServerMessage } from '../message/server'
import { waitForSetupMessage } from '../message/setup/get'
import { uploadMpcSetupMessage } from '../message/setup/upload'
import { sleep } from '@vultisig/lib-utils/sleep'
import { initializeMldsaLib } from './initializeMldsa'
import { mldsaKeygenLevel } from './mldsaLevel'

type MldsaKeygenResult = {
  keyshare: string
  publicKey: string
}

export class MldsaKeygen {
  private readonly isInitiateDevice: boolean
  private readonly serverURL: string
  private readonly sessionId: string
  private readonly localPartyId: string
  private readonly keygenCommittee: string[]
  private readonly hexEncryptionKey: string
  private readonly timeoutMs: number
  private readonly messageId: string
  private readonly setupMessageId: string
  private isKeygenComplete: boolean = false
  private sequenceNo: number = 0
  private cache: Record<string, string> = {}
  private setupMessage: Uint8Array = new Uint8Array()

  constructor(
    isInitiateDevice: boolean,
    serverURL: string,
    sessionId: string,
    localPartyId: string,
    keygenCommittee: string[],
    hexEncryptionKey: string,
    options?: {
      timeoutMs?: number
      messageId?: string
      setupMessageId?: string
    }
  ) {
    this.isInitiateDevice = isInitiateDevice
    this.serverURL = serverURL
    this.sessionId = sessionId
    this.localPartyId = localPartyId
    this.keygenCommittee = keygenCommittee
    this.hexEncryptionKey = hexEncryptionKey
    this.timeoutMs = options?.timeoutMs ?? 60000
    // Empty string matches VultiServer keygen relay routing (ProcessCreateMldsa / classic keygen).
    // TSS batching passes explicit ids (e.g. p-mldsa / p-mldsa-setup) via options.
    this.messageId = options?.messageId ?? ''
    this.setupMessageId = options?.setupMessageId ?? this.messageId
  }

  private async processOutbound(session: KeygenSession, signal: AbortSignal): Promise<boolean> {
    if (signal.aborted) {
      return true
    }

    const message = session.outputMessage()
    if (message === undefined) {
      if (this.isKeygenComplete) {
        return true
      }

      await sleep(100)
      return this.processOutbound(session, signal)
    }

    const body = toMpcServerMessage(message.body, this.hexEncryptionKey)

    this.sequenceNo = await sendMpcRelayMessages({
      serverUrl: this.serverURL,
      sessionId: this.sessionId,
      messageId: this.messageId,
      receivers: message.receivers,
      sequenceNo: this.sequenceNo,
      message: {
        session_id: this.sessionId,
        from: this.localPartyId,
        body,
        hash: getMessageHash(base64Encode(message.body)),
      },
      signal,
    })

    await sleep(100)
    return this.processOutbound(session, signal)
  }

  private async processInbound(session: KeygenSession, signal: AbortSignal, start: number): Promise<boolean> {
    if (signal.aborted) {
      return false
    }

    try {
      const elapsed = Date.now() - start
      if (elapsed > this.timeoutMs * 2) {
        this.isKeygenComplete = true
        return false
      }

      const parsedMessages = await getMpcRelayMessages({
        serverUrl: this.serverURL,
        localPartyId: this.localPartyId,
        sessionId: this.sessionId,
        messageId: this.messageId,
        signal,
      })
      if (signal.aborted) {
        return false
      }

      if (parsedMessages.length === 0) {
        await sleep(100)
        return this.processInbound(session, signal, start)
      }

      for (const msg of parsedMessages) {
        if (signal.aborted) {
          return false
        }

        const cacheKey = `${msg.session_id}-${msg.from}-${msg.hash}`
        if (this.cache[cacheKey]) {
          continue
        }

        const decryptedMessage = fromMpcServerMessage(msg.body, this.hexEncryptionKey)
        const isFinish = session.inputMessage(decryptedMessage)
        if (isFinish) {
          await sleep(1000)
          this.isKeygenComplete = true
          return true
        }

        this.cache[cacheKey] = ''
        await deleteMpcRelayMessage({
          serverUrl: this.serverURL,
          localPartyId: this.localPartyId,
          sessionId: this.sessionId,
          messageHash: msg.hash,
          messageId: this.messageId,
          signal,
        })
      }

      await sleep(100)
      return this.processInbound(session, signal, start)
    } catch (error) {
      if (signal.aborted) {
        return false
      }
      console.error('MLDSA processInbound error:', error)
      await sleep(100)
      return this.processInbound(session, signal, start)
    }
  }

  private async startKeygen(attempt: number): Promise<MldsaKeygenResult> {
    this.isKeygenComplete = false
    this.cache = {}
    this.sequenceNo = 0

    try {
      if (this.isInitiateDevice && attempt === 0) {
        const threshold = getKeygenThreshold(this.keygenCommittee.length)
        this.setupMessage = KeygenSession.setup(mldsaKeygenLevel, undefined, threshold, this.keygenCommittee)

        const encryptedSetupMsg = toMpcServerMessage(this.setupMessage, this.hexEncryptionKey)
        await uploadMpcSetupMessage({
          serverUrl: this.serverURL,
          message: encryptedSetupMsg,
          sessionId: this.sessionId,
          messageId: this.setupMessageId,
        })
      } else {
        const encodedEncryptedSetupMsg = await waitForSetupMessage({
          serverUrl: this.serverURL,
          sessionId: this.sessionId,
          messageId: this.setupMessageId,
        })
        this.setupMessage = fromMpcServerMessage(encodedEncryptedSetupMsg, this.hexEncryptionKey)
      }

      const session = new KeygenSession(this.setupMessage, this.localPartyId)

      const start = Date.now()
      const inboundResult = await runMpcRelayProcessing({
        processOutbound: signal => this.processOutbound(session, signal),
        processInbound: signal => this.processInbound(session, signal, start),
      })

      if (inboundResult) {
        const keyShare: Keyshare = session.finish()
        return {
          keyshare: base64Encode(keyShare.toBytes()),
          publicKey: Buffer.from(keyShare.publicKey()).toString('hex'),
        }
      }

      throw new Error('MLDSA keygen failed')
    } catch (error) {
      if (error instanceof Error) {
        console.error('MLDSA keygen error:', error.message)
      }
      throw error
    }
  }

  public async startKeygenWithRetry(): Promise<MldsaKeygenResult> {
    await initializeMldsaLib()

    for (let i = 0; i < 3; i++) {
      try {
        return await this.startKeygen(i)
      } catch (error) {
        console.error(`MLDSA keygen attempt ${i} failed:`, error)
      }
    }
    throw new Error('MLDSA keygen failed after 3 attempts')
  }
}
