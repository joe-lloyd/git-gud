import { describe, it, expect } from 'vitest'
import { peerRepoName, peerDisplayPath } from '../lib/peerPath'

describe('peerPath', () => {
  it('derives display names like local paths do', () => {
    expect(peerRepoName('gitgud-peer://abc/C:/code/app')).toBe('app')
    expect(peerRepoName('gitgud-peer://abc/Users/joe/git-gud')).toBe('git-gud')
    expect(peerDisplayPath('gitgud-peer://abc/C:/code/app')).toBe('C:/code/app')
    expect(peerDisplayPath('/local/x')).toBe('/local/x')
  })
})
