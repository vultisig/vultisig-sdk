import { describe, expect, it } from 'vitest'

import { defaultProofServiceUrl } from './claim/proofService'
import { qbtcRestUrl, qbtcTendermintRpcUrl } from './tendermintRpcUrl'

describe('QBTC endpoints', () => {
  it('uses the dedicated qbtc.net hosts, with no trailing slash since callers append paths', () => {
    expect(qbtcRestUrl).toBe('https://rest.qbtc.net')
    expect(qbtcTendermintRpcUrl).toBe('https://rpc.qbtc.net')
    expect(defaultProofServiceUrl).toBe('https://proof-service.qbtc.net')
  })
})
