import { type ChangeFacts, replayOf, startOf, totalLength } from '@gitgud/peer-protocol'
import { expect, it } from 'vitest'
import { changeOf, factsOf, handDriven } from '../fixtures/changes'

const { steps } = replayOf(factsOf())
const LENGTH = totalLength(steps)
const [first, second] = [changeOf(), changeOf({ id: 'two' })]
const known = (): Promise<ChangeFacts> => Promise.resolve(factsOf())
const onlySecond = (id: string): Promise<ChangeFacts | null> => Promise.resolve(id === 'two' ? factsOf() : null)

it('plays live changes one after another and closes by itself', async () => {
  const { player, pass, rest } = handDriven(known)
  await player.open([first, second], 'live')
  pass(LENGTH / 2)
  expect(player.state()).toMatchObject({ change: { id: 'one' }, isPlaying: true, queue: [{ id: 'two' }] })

  pass(LENGTH)
  await expect.poll(() => player.state().change?.id).toBe('two')
  pass(LENGTH + 200)
  expect(player.state()).toMatchObject({ change: { id: 'two' }, elapsed: LENGTH, isPlaying: false })
  rest()
  expect(player.state()).toMatchObject({ change: null, replay: null })
})

it('stays open once you pause it, and starts again from the beginning after the end', async () => {
  const { player, pass, rest } = handDriven(known)
  await player.open([first], 'live')
  pass(500)
  player.toggle()
  const { elapsed } = player.state()
  pass(1000)
  expect(player.state()).toMatchObject({ elapsed, isPlaying: false })

  player.toggle()
  pass(LENGTH + 200)
  rest()
  expect(player.state()).toMatchObject({ change: { id: 'one' }, elapsed: LENGTH })
  player.toggle()
  expect(player.state()).toMatchObject({ elapsed: 0, isPlaying: true })
})

it('goes to a step, back to its start, and then to the step before', async () => {
  const { player, pass } = handDriven(known)
  await player.open([first], 'review')
  player.goToStep(1)
  pass(1000)
  player.skip(-1)
  expect(player.state().elapsed).toBe(startOf(steps, 1))
  player.skip(-1)
  expect(player.state().elapsed).toBe(0)
  player.skip(1)
  expect(player.state().elapsed).toBe(startOf(steps, 1))
})

it('stops where you drag the slider, and leaves the rest of the queue', async () => {
  const { player, pass, rest } = handDriven(known)
  await player.open([first, second], 'live')
  pass(200)
  player.seek(LENGTH - 100)
  pass(1000)
  rest()
  expect(player.state()).toMatchObject({ change: { id: 'one' }, elapsed: LENGTH - 100, isPlaying: false, queue: [] })
})

it('skips a change git no longer knows, and closes when none is left', async () => {
  const { player } = handDriven(onlySecond)
  await player.open([first, second], 'live')
  expect(player.state().change?.id).toBe('two')
  await player.open([first], 'review')
  expect(player.state().change).toBeNull()
})

it('ignores a change that loads after you closed the replay', async () => {
  const { player } = handDriven(known)
  const opening = player.open([first], 'review')
  player.close()
  await opening
  expect(player.state().change).toBeNull()
})

it('does not start by itself when you got busy while it was loading', async () => {
  const { player, desk } = handDriven(known)
  const opening = player.open([first, second], 'live')
  desk.isFree = false
  await opening
  expect(player.state().change).toBeNull()
  await player.open([first], 'review')
  expect(player.state().change?.id).toBe('one')
})

it('plays at one speed when you go to a step before the first frame', async () => {
  const { player, pass } = handDriven(known)
  await player.open([first], 'review')
  player.goToStep(0)
  pass(1000)
  expect(player.state().elapsed).toBeLessThanOrEqual(1000)
})
