import { expect, it } from 'vitest'
import { eventTime, mergeThreadSeen, threadTime } from './threadSeen.js'
import { planMetaSync } from './userMeta.js'

it('объединяет прочитанные ветки двух устройств по максимуму и не создает повторную отправку', () => {
  const local = { a: 5, b: 2 }
  const remote = { a: 4, c: 3 }
  const value = { a: 5, b: 2, c: 3 }
  expect(mergeThreadSeen(remote, local)).toEqual(value)
  const plan = { kind: 'thread_seen', hasRemote: true, local, remote }
  expect(planMetaSync(plan)).toMatchObject({ value, dirty: 1, write: true })
  expect(planMetaSync({ ...plan, local: value, remote: value })).toMatchObject({ dirty: 0, write: false })
  const large = Object.fromEntries(Array.from({ length: 520 }, (_, i) => ['w' + i, i + 1]))
  expect(Object.keys(mergeThreadSeen(large, {}))).toHaveLength(512)
  expect(mergeThreadSeen(large, {})).not.toHaveProperty('w0')
})

it('учитывает серверные доли секунды, старый кэш и только показанные комментарии', () => {
  const at = '2026-12-01T10:00:00.123456Z'
  expect(eventTime(at)).toBe(eventTime('2026-12-01T13:00:00.123+03:00') + 456)
  const c = { id: 'c', user_id: 'me', created_at: '2026-11-30T10:00:00Z' }
  const r = { commentId: 'c', workoutId: 'w', at }
  expect(threadTime([c], 'me', 'w', [r])).toBe(eventTime(at))
  expect(threadTime([{ ...c, last_reaction_at: at }], 'me', 'w')).toBe(eventTime(at))
  expect(threadTime([{ ...c, last_reaction_at: null }], 'me', 'w', [r])).toBe(eventTime(c.created_at))
  expect(threadTime([{ ...c, pending: true }], 'me', 'w', [r])).toBe(0)
  expect(threadTime([c], 'me', 'other', [r])).toBe(eventTime(c.created_at))
})
