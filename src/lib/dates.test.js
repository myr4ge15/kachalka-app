import { describe, it, expect, vi } from 'vitest'
import { fmtAgo, fmtDate, fmtHomeTitle, fmtWhen, toDateInput, fromDateInput, fmtDayChip, fmtCardDate, withStartTime, workoutStartTime } from './dates.js'

it('форматирует местный день и часы около полуночи', () => {
  vi.useFakeTimers()
  try {
    vi.setSystemTime(new Date(2026, 10, 30, 0, 5))
    expect(fmtHomeTitle()).toBe('Понедельник, 30 ноября')
    expect(fmtWhen(new Date().toISOString())).toBe('сегодня · 00:05')
    expect(fmtWhen(new Date(2026, 10, 29, 23, 55))).toBe('вчера · 23:55')
    expect(fmtWhen(new Date(2026, 10, 28, 12))).toBe('28.11.2026')
    expect(fmtWhen('')).toBe('')
    expect(fmtWhen('invalid')).toBe('')
  } finally {
    vi.useRealTimers()
  }
})

it('показывает местное начало, в том числе полночь; старая дата без времени остается датой', () => {
  const day = '2026-11-27'
  expect(workoutStartTime(day)).toBe('')
  expect(workoutStartTime()).toBe('')
  expect(workoutStartTime('T-invalid')).toBe('')
  expect(fmtCardDate(day, new Date(2026, 10, 30))).toBe('Пт, 27 ноября')
  const midnight = withStartTime(day, '00:00')
  const late = withStartTime(midnight, '23:45')
  expect(toDateInput(midnight)).toBe(day)
  expect(toDateInput(late)).toBe(day)
  expect(workoutStartTime(midnight)).toBe('00:00')
  expect(workoutStartTime(late)).toBe('23:45')
})

describe('fmtDate', () => {
  it('формат дд.мм.гггг', () => {
    expect(fmtDate('2026-07-23T12:00:00.000Z')).toMatch(/^\d{2}\.\d{2}\.\d{4}$/)
  })
})

describe('toDateInput / fromDateInput', () => {
  it('round-trip сохраняет календарный день (TZ-независимо)', () => {
    const iso = fromDateInput('2026-07-23', '2026-01-01T08:30:00.000Z')
    expect(toDateInput(iso)).toBe('2026-07-23')
  })
  it('fromDateInput сохраняет время суток исходной даты', () => {
    const prev = '2026-01-01T08:30:00.000Z'
    const d = new Date(fromDateInput('2026-07-23', prev))
    expect(d.getHours()).toBe(new Date(prev).getHours())
    expect(d.getMinutes()).toBe(new Date(prev).getMinutes())
  })
  it('пустой prevIso → день берется из value', () => {
    expect(toDateInput(fromDateInput('2020-02-29', ''))).toBe('2020-02-29')
  })
})

describe('fmtAgo', () => {
  const now = 1_700_000_000_000
  const ago = (ms) => fmtAgo(now - ms, now)

  it('свежее (<45 c) → «только что»', () => {
    expect(ago(0)).toBe('только что')
    expect(ago(44_000)).toBe('только что')
  })
  it('минуты', () => {
    expect(ago(60_000)).toBe('1 мин назад')
    expect(ago(45_000)).toBe('1 мин назад')
    expect(ago(5 * 60_000)).toBe('5 мин назад')
    expect(ago(59 * 60_000)).toBe('59 мин назад')
  })
  it('часы', () => {
    expect(ago(60 * 60_000)).toBe('1 ч назад')
    expect(ago(5 * 60 * 60_000)).toBe('5 ч назад')
  })
  it('дни', () => {
    expect(ago(24 * 60 * 60_000)).toBe('1 дн назад')
    expect(ago(3 * 24 * 60 * 60_000)).toBe('3 дн назад')
  })
  it('пустой/невалидный/будущий → пусто', () => {
    expect(fmtAgo(null, now)).toBe('')
    expect(fmtAgo(undefined, now)).toBe('')
    expect(fmtAgo(0, now)).toBe('')
    expect(fmtAgo(now + 10_000, now)).toBe('') // будущая метка → '' (не «только что»)
  })
})

describe('fmtDayChip', () => {
  const now = new Date(2026, 8, 30, 12, 0)
  it('сегодня / вчера / другой день / другой год', () => {
    expect(fmtDayChip(new Date(2026, 8, 30, 9).toISOString(), now)).toBe('Сегодня, 30 сентября')
    expect(fmtDayChip(new Date(2026, 8, 29, 20).toISOString(), now)).toBe('Вчера, 29 сентября')
    expect(fmtDayChip(new Date(2026, 8, 27, 20).toISOString(), now)).toBe('27 сентября')
    expect(fmtDayChip(new Date(2025, 11, 31, 20).toISOString(), now)).toBe('31 декабря 2025')
  })
  it('пусто и мусор → пустая строка', () => {
    expect(fmtDayChip('', now)).toBe('')
    expect(fmtDayChip('nope', now)).toBe('')
  })
})

describe('fmtCardDate', () => {
  const now = new Date(2026, 8, 30, 12, 0)
  it('сегодня/вчера как у чипа, иначе с днем недели', () => {
    expect(fmtCardDate(new Date(2026, 8, 30, 9).toISOString(), now)).toBe('Сегодня, 30 сентября')
    expect(fmtCardDate(new Date(2026, 8, 28, 9).toISOString(), now)).toBe('Пн, 28 сентября')
    expect(fmtCardDate(new Date(2025, 11, 31, 9).toISOString(), now)).toBe('Ср, 31 декабря 2025')
    expect(fmtCardDate('', now)).toBe('')
  })
})
