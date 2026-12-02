import { describe, expect, it } from 'vitest'
import { personalBadgeHistory } from './personalBadges.js'
import { homeBadgeHint } from './badges.js'

const entry = (weight, reps, metric = 'weight') => ({
  exercise: { id: 'ex', name: 'Моё упражнение', metric }, sets: [{ weight, reps }],
})
const workout = (day, ...entries) => ({ id: day, performed_at: day, entries })
const earned = (...rows) => personalBadgeHistory(rows).earned

describe('личные достижения', () => {
  it('до выпуска есть база сравнения, но нет личных наград и недель для значка', () => {
    const rows = ['2026-10-12', '2026-10-19', '2026-10-26', '2026-11-02', '2026-11-09', '2026-11-29']
      .map((day, i) => workout(day, entry(20, i + 3)))
    expect(personalBadgeHistory(rows)).toEqual({ earned: {}, leader: null })
    const result = personalBadgeHistory([...rows, workout('2026-11-30', entry(20, 9))])
    expect(result.earned.plus_one.at).toBe('2026-11-30')
    expect(result.leader.count).toBe(1)
  })
  it('повтор настоящего рекорда в другой день с той же нагрузкой и повторами', () => {
    const a = workout('2027-01-21', entry(10, 5))
    const b = workout('2027-01-22', entry(20, 5))
    const sameDay = { ...b, id: 'evening' }
    expect(earned(a, b, sameDay, workout('2027-01-23', entry(20, 4))).encore).toBeUndefined()
    expect(earned(b, workout('2027-01-23', entry(20, 5)), a).encore?.at).toBe('2027-01-23')
    expect(earned(a, workout('2027-01-22', entry(10, 5))).encore).toBeUndefined()
  })
  it('сравнивает повторы с максимумом прошлых тренировок на том же весе', () => {
    const a = workout('2027-01-21', entry(10, 4), entry(10, 5), entry(20, 2))
    expect(earned(a).plus_one).toBeUndefined()
    expect(earned(a, workout('2027-01-22', entry(10, 6))).plus_one?.at).toBe('2027-01-22')
  })
  it('учитывает первый самостоятельный подход только после противовеса', () => {
    const a = workout('2027-01-21', entry(-5, 8, 'reps'))
    const b = workout('2027-01-22', entry(0, 2, 'reps'))
    expect(earned(a, b).unassisted?.at).toBe(b.performed_at)
    expect(earned(workout('2026-12-22', entry(0, 1, 'reps')), a, b).unassisted).toBeUndefined()
    expect(earned(workout('2027-01-21', { ...entry(-5, 8, 'reps'), phase: 'warmup' }), b).unassisted).toBeUndefined()
  })
  it('возвращение на второй отдельный день из семи после перерыва', () => {
    const rows = [workout('2027-01-21'), workout('2027-02-11'), workout('2027-02-11')]
    expect(earned(...rows).comeback).toBeUndefined()
    expect(earned(...rows, workout('2027-02-17')).comeback?.at).toBe('2027-02-17')
    expect(earned(...rows, workout('2027-02-18')).comeback).toBeUndefined()
  })
  it('считает разные недели и сохраняет упражнение первой шестой недели', () => {
    const rows = ['2026-12-28', '2026-12-29', '2027-01-04', '2027-01-18', '2027-01-25', '2027-02-01', '2027-02-15']
      .map(date => workout(date, entry(20, 5)))
    expect(homeBadgeHint(rows.slice(0, -1), {}, '2027-02-01')?.id).toBe('signature_weeks')
    expect(homeBadgeHint(rows.slice(0, -1), { signature_weeks: { at: 'x' } }, '2027-03-22')).toBeNull()
    expect(earned(...rows).signature_weeks).toMatchObject({ at: '2027-02-15', name: 'Моё упражнение' })
  })
  it('предлагает только достижение в одном шаге, учитывает активную серию', () => {
    const rows = [workout('2027-01-25'), workout('2027-02-01')]
    expect(homeBadgeHint([], {})).toBeNull()
    expect(homeBadgeHint(rows, {}, '2027-02-03')?.id).toBe('streak_3')
    expect(homeBadgeHint(rows, {}, '2027-03-22')).toBeNull()
    expect(homeBadgeHint(Array.from({ length: 9 }, (_, i) => ({ ...rows[0], id: String(i) })), {}, '2027-01-25')?.id).toBe('reg_10')
  })
})
