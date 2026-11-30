import { describe, expect, it } from 'vitest'
import { personalBadgeHistory } from './personalBadges.js'
import { homeBadgeHint } from './badges.js'

const entry = (weight, reps, metric = 'weight') => ({
  exercise: { id: 'ex', name: 'Моё упражнение', metric }, sets: [{ weight, reps }],
})
const workout = (day, ...entries) => ({ id: day, performed_at: day, entries })
const earned = (...rows) => personalBadgeHistory(rows).earned

describe('личные достижения', () => {
  it('повтор настоящего рекорда в другой день с той же нагрузкой и повторами', () => {
    const a = workout('2026-10-01', entry(10, 5))
    const b = workout('2026-10-02', entry(20, 5))
    const sameDay = { ...b, id: 'evening' }
    expect(earned(a, b, sameDay, workout('2026-10-03', entry(20, 4))).encore).toBeUndefined()
    expect(earned(b, workout('2026-10-03', entry(20, 5)), a).encore?.at).toBe('2026-10-03')
    expect(earned(a, workout('2026-10-02', entry(10, 5))).encore).toBeUndefined()
  })
  it('сравнивает повторы с максимумом прошлых тренировок на том же весе', () => {
    const a = workout('2026-10-01', entry(10, 4), entry(10, 5), entry(20, 2))
    expect(earned(a).plus_one).toBeUndefined()
    expect(earned(a, workout('2026-10-02', entry(10, 6))).plus_one?.at).toBe('2026-10-02')
  })
  it('учитывает первый самостоятельный подход только после противовеса', () => {
    const a = workout('2026-10-01', entry(-5, 8, 'reps'))
    const b = workout('2026-10-02', entry(0, 2, 'reps'))
    expect(earned(a, b).unassisted?.at).toBe(b.performed_at)
    expect(earned(workout('2026-09-01', entry(0, 1, 'reps')), a, b).unassisted).toBeUndefined()
    expect(earned(workout('2026-10-01', { ...entry(-5, 8, 'reps'), phase: 'warmup' }), b).unassisted).toBeUndefined()
  })
  it('возвращение на второй отдельный день из семи после перерыва', () => {
    const rows = [workout('2026-10-01'), workout('2026-10-22'), workout('2026-10-22')]
    expect(earned(...rows).comeback).toBeUndefined()
    expect(earned(...rows, workout('2026-10-28')).comeback?.at).toBe('2026-10-28')
    expect(earned(...rows, workout('2026-10-29')).comeback).toBeUndefined()
  })
  it('считает разные недели и сохраняет упражнение первой шестой недели', () => {
    const rows = ['09-07', '09-08', '09-14', '09-28', '10-05', '10-12', '10-26']
      .map(date => workout('2026-' + date, entry(20, 5)))
    expect(homeBadgeHint(rows.slice(0, -1), {}, '2026-10-12')?.id).toBe('signature')
    expect(homeBadgeHint(rows.slice(0, -1), { signature: { at: 'x' } }, '2026-11-30')).toBeNull()
    expect(earned(...rows).signature).toMatchObject({ at: '2026-10-26', name: 'Моё упражнение' })
  })
  it('предлагает только достижение в одном шаге, учитывает активную серию', () => {
    const rows = [workout('2026-10-05'), workout('2026-10-12')]
    expect(homeBadgeHint([], {})).toBeNull()
    expect(homeBadgeHint(rows, {}, '2026-10-14')?.id).toBe('streak_3')
    expect(homeBadgeHint(rows, {}, '2026-11-30')).toBeNull()
    expect(homeBadgeHint(Array.from({ length: 9 }, (_, i) => ({ ...rows[0], id: String(i) })), {}, '2026-10-05')?.id).toBe('reg_10')
  })
})
