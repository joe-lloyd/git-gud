import React from 'react'
import { it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { WorkingTree } from '../../src/renderer/components/WorkingTree/WorkingTree'

const status = {
  staged: [], unstaged: [{ path: 'a.txt', status: 'M', add: 12, del: 3 }], untracked: [],
  branch: 'main', ahead: 0, behind: 0, inBisect: false,
}

it('shows how many lines each changed file adds and removes', () => {
  render(<WorkingTree repoPath="/repo" status={status} onRefresh={() => {}} onCommitted={() => {}} onSelectDiff={() => {}} onCommitRun={() => {}} />)
  expect(screen.getByText('+12')).toBeInTheDocument()
  expect(screen.getByText('-3')).toBeInTheDocument()
})
