// Тесты слияния личного meta между устройствами (lib/userMeta.js). Фокус —
// краевые кейсы, ради которых мы не взяли тупой last-write-wins: откат метки
// «прочитано» назад и потеря бейджа, полученного офлайн на другом устройстве.
import { describe, it, expect } from 'vitest'
import { mergeMetaValue, planMetaSync, sameMetaValue, SYNCED_KINDS, metaKeyFor } from './userMeta.js'

const NOW = '2026-07-24T12:00:00.000Z'

describe('metaKeyFor / SYNCED_KINDS', () => {
  it('локальный ключ = род + userId (прежние ключи Dexie не меняются)', () => {
    expect(metaKeyFor('badges', 'u1')).toBe('badges_u1')
    expect(metaKeyFor('notif_seen_at', 'u1')).toBe('notif_seen_at_u1')
  })

  it('синкаем ровно семь родов ключей (body — «Вес и замеры», 27.10.2026)', () => {
    // ⚠️ Тест-страховка к инварианту AGENTS.md: список обязан совпадать с белым
    // списком в upsert_user_meta (supabase/migrations/20261027150000_user_meta_body.sql), иначе push упрется в
    // `unknown user_meta key`. Меняешь здесь — меняй и там.
    expect(SYNCED_KINDS).toEqual(['badges', 'prog', 'notif_seen_at', 'rpe', 'accent', 'fav', 'body'])
  })
})

describe('mergeMetaValue — rpe (оценки «как пошло»)', () => {
  const rec = (at, ex) => ({ at, ex })
  const merge = (local, remote, localAt, remoteAt) =>
    mergeMetaValue({ kind: 'rpe', local, remote, localAt, remoteAt })

  it('объединяет оценки, а не переписывает: офлайн-оценка переживает синк', () => {
    // Телефон оценил жим офлайн, ноут в это же время оценил тягу другой тренировки.
    const local = { w1: rec('2026-07-01', { bench: 'hard' }) }
    const remote = { w2: rec('2026-07-02', { row: 'easy' }) }
    const out = merge(local, remote, NOW, NOW)
    expect(out.w1.ex).toEqual({ bench: 'hard' })
    expect(out.w2.ex).toEqual({ row: 'easy' })
  })

  it('внутри одной тренировки объединяет разные упражнения', () => {
    const local = { w1: rec('2026-07-01', { bench: 'hard' }) }
    const remote = { w1: rec('2026-07-01', { squat: 'ok' }) }
    expect(merge(local, remote, NOW, NOW).w1.ex).toEqual({ bench: 'hard', squat: 'ok' })
  })

  it('спор об ОДНОЙ оценке решает время правки (LWW только на спорной паре)', () => {
    const local = { w1: rec('2026-07-01', { bench: 'easy' }) }
    const remote = { w1: rec('2026-07-01', { bench: 'hard' }) }
    const older = '2026-07-24T11:00:00.000Z'
    expect(merge(local, remote, NOW, older).w1.ex.bench).toBe('easy')
    expect(merge(local, remote, older, NOW).w1.ex.bench).toBe('hard')
    // при равенстве времени остается локальное (как у LWW-родов)
    expect(merge(local, remote, NOW, NOW).w1.ex.bench).toBe('easy')
  })

  it('пустая сторона не стирает вторую (общее правило mergeMetaValue)', () => {
    const local = { w1: rec('2026-07-01', { bench: 'easy' }) }
    expect(merge(local, null, NOW, NOW)).toEqual(local)
    expect(merge(null, local, NOW, NOW)).toEqual(local)
  })
})

describe('sameMetaValue', () => {
  it('порядок ключей объекта не считается изменением', () => {
    expect(sameMetaValue({ a: 1, b: 2 }, { b: 2, a: 1 })).toBe(true)
  })

  it('null и undefined — одно «пусто», а null vs {} — нет', () => {
    expect(sameMetaValue(null, undefined)).toBe(true)
    expect(sameMetaValue(null, {})).toBe(false)
  })
})

describe('mergeMetaValue: notif_seen_at', () => {
  const merge = (local, remote) => mergeMetaValue({ kind: 'notif_seen_at', local, remote })

  it('берет максимум времени (метка «прочитано» не откатывается назад)', () => {
    expect(merge('2026-07-01T00:00:00.000Z', '2026-07-10T00:00:00.000Z')).toBe('2026-07-10T00:00:00.000Z')
    expect(merge('2026-07-10T00:00:00.000Z', '2026-07-01T00:00:00.000Z')).toBe('2026-07-10T00:00:00.000Z')
  })

  it('пустая сторона не затирает непустую', () => {
    expect(merge(null, '2026-07-10T00:00:00.000Z')).toBe('2026-07-10T00:00:00.000Z')
    expect(merge('2026-07-10T00:00:00.000Z', null)).toBe('2026-07-10T00:00:00.000Z')
  })
})

describe('mergeMetaValue: badges', () => {
  it('ранний бэкфилл с другого устройства не перетирает заново полученный значок', () => {
    const old = { plus_one: { at: '2026-05-01' }, signature: { at: '2027-02-01' }, reg_1: { at: '2026-04-01' } }
    const valid = { plus_one: { at: '2026-12-02', backfilled: false }, signature_weeks: { at: '2027-02-02' } }
    expect(mergeMetaValue({ kind: 'badges', local: valid, remote: old })).toEqual({ ...valid, reg_1: old.reg_1 })
  })
  const merge = (local, remote) => mergeMetaValue({ kind: 'badges', local, remote })

  it('объединяет вехи с обоих устройств', () => {
    const out = merge(
      { first: { at: '2026-01-01T00:00:00.000Z' } },
      { hundred: { at: '2026-02-01T00:00:00.000Z' } }
    )
    expect(Object.keys(out).sort()).toEqual(['first', 'hundred'])
  })

  it('у общей вехи держит САМУЮ РАННЮЮ дату получения', () => {
    const out = merge(
      { first: { at: '2026-03-01T00:00:00.000Z' } },
      { first: { at: '2026-01-05T00:00:00.000Z' } }
    )
    expect(out.first.at).toBe('2026-01-05T00:00:00.000Z')
  })

  it('живое получение не деградирует до backfilled', () => {
    const out = merge(
      { first: { at: '2026-01-01T00:00:00.000Z', backfilled: false } },
      { first: { at: '2026-01-01T00:00:00.000Z', backfilled: true } }
    )
    expect(out.first.backfilled).toBe(false)
  })

  it('историческая с обеих сторон остается исторической', () => {
    const out = merge(
      { first: { at: '2026-01-01T00:00:00.000Z', backfilled: true } },
      { first: { at: '2026-01-02T00:00:00.000Z', backfilled: true } }
    )
    expect(out.first.backfilled).toBe(true)
  })
})

describe('mergeMetaValue: prog (last-write-wins)', () => {
  const local = { enabled: false, byExercise: {} }
  const remote = { enabled: true, byExercise: {} }

  it('позднее правленное побеждает', () => {
    expect(mergeMetaValue({ kind: 'prog', local, remote, localAt: '2026-07-01', remoteAt: '2026-07-02' })).toBe(remote)
    expect(mergeMetaValue({ kind: 'prog', local, remote, localAt: '2026-07-03', remoteAt: '2026-07-02' })).toBe(local)
  })

  it('при равных отметках оставляем локальное (не дергаем экран зря)', () => {
    expect(mergeMetaValue({ kind: 'prog', local, remote, localAt: '2026-07-02', remoteAt: '2026-07-02' })).toBe(local)
  })
})

describe('planMetaSync — базис серверной версии (часы телефона отстают)', () => {
  const SRV = '2026-10-02T10:00:20.000Z' // updated_at последнего push
  it('сервер не менялся с базиса → локальная правка побеждает, даже если ее время «раньше» серверного', () => {
    const p = planMetaSync({
      kind: 'fav', local: ['A', 'B'], remote: ['A'],
      localAt: '2026-10-02T10:00:15.000Z', // часы отстают на 15 с: правка через 10 с после синка
      remoteAt: SRV, hasRemote: true, now: NOW, base: SRV, localDirty: true,
    })
    expect(p.value).toEqual(['A', 'B'])
    expect(p.write).toBe(false)
    expect(p.dirty).toBe(1)
  })
  it('сервер изменился после базиса (другое устройство) → честный спор по времени', () => {
    const p = planMetaSync({
      kind: 'fav', local: ['A', 'B'], remote: ['C'],
      localAt: '2026-10-02T10:00:15.000Z', remoteAt: '2026-10-02T10:05:00.000Z',
      hasRemote: true, now: NOW, base: SRV, localDirty: true,
    })
    expect(p.value).toEqual(['C'])
    expect(p.base).toBe('2026-10-02T10:05:00.000Z')
  })
  it('без базиса (старое состояние) — как раньше, LWW', () => {
    const p = planMetaSync({
      kind: 'fav', local: ['A', 'B'], remote: ['A'],
      localAt: '2026-10-02T10:00:15.000Z', remoteAt: SRV, hasRemote: true, now: NOW, localDirty: true,
    })
    expect(p.value).toEqual(['A'])
  })
  it('принятая серверная версия становится новым базисом', () => {
    const p = planMetaSync({
      kind: 'prog', local: null, remote: { enabled: true }, localAt: '', remoteAt: SRV, hasRemote: true, now: NOW,
    })
    expect(p.base).toBe(SRV)
  })
})

describe('planMetaSync', () => {
  it('строки на сервере нет, локально есть → бэкофилл (dirty без перезаписи)', () => {
    const p = planMetaSync({
      kind: 'badges', local: { first: { at: '2026-01-01' } }, remote: null,
      localAt: '2026-01-01', remoteAt: '', hasRemote: false, now: NOW,
    })
    expect(p).toMatchObject({ write: false, dirty: 1, at: '2026-01-01' })
  })

  it('пусто с обеих сторон → ничего не делаем', () => {
    const p = planMetaSync({
      kind: 'prog', local: null, remote: null,
      localAt: '', remoteAt: '', hasRemote: false, now: NOW,
    })
    expect(p).toMatchObject({ value: null, write: false, dirty: 0 })
  })

  it('сервер новее → пишем локально, отправлять нечего, watermark серверный', () => {
    const p = planMetaSync({
      kind: 'notif_seen_at', local: '2026-07-01T00:00:00.000Z', remote: '2026-07-10T00:00:00.000Z',
      localAt: '2026-07-01', remoteAt: '2026-07-10T00:00:01.000Z', hasRemote: true, now: NOW,
    })
    expect(p).toMatchObject({
      value: '2026-07-10T00:00:00.000Z', write: true, dirty: 0, at: '2026-07-10T00:00:01.000Z',
    })
  })

  it('локальное новее → локально ничего не трогаем, но отправляем наверх', () => {
    const p = planMetaSync({
      kind: 'notif_seen_at', local: '2026-07-20T00:00:00.000Z', remote: '2026-07-10T00:00:00.000Z',
      localAt: '2026-07-20', remoteAt: '2026-07-10T00:00:01.000Z', hasRemote: true, now: NOW,
    })
    expect(p).toMatchObject({ value: '2026-07-20T00:00:00.000Z', write: false, dirty: 1, at: NOW })
  })

  it('слияние бейджей дало третье состояние → и пишем локально, и шлем на сервер', () => {
    const p = planMetaSync({
      kind: 'badges',
      local: { first: { at: '2026-01-01T00:00:00.000Z' } },
      remote: { hundred: { at: '2026-02-01T00:00:00.000Z' } },
      localAt: '2026-01-01', remoteAt: '2026-02-01T00:00:01.000Z', hasRemote: true, now: NOW,
    })
    expect(Object.keys(p.value).sort()).toEqual(['first', 'hundred'])
    expect(p).toMatchObject({ write: true, dirty: 1, at: NOW })
  })

  it('состояния совпали → ни записи, ни отправки', () => {
    const same = { enabled: true, byExercise: { ex1: { step: 2.5 } } }
    const p = planMetaSync({
      kind: 'prog', local: same, remote: { byExercise: { ex1: { step: 2.5 } }, enabled: true },
      localAt: '2026-07-01', remoteAt: '2026-07-02', hasRemote: true, now: NOW,
    })
    expect(p).toMatchObject({ write: false, dirty: 0, at: '2026-07-02' })
  })
})

describe('accent — last-write-wins', () => {
  it('правка позже побеждает, при равенстве — локальная', () => {
    const local = { id: 'teal', hue: 200 }
    const remote = { id: 'peach', hue: 200 }
    expect(mergeMetaValue({ kind: 'accent', local, remote, localAt: '2026-09-30T10:00:00Z', remoteAt: '2026-09-30T11:00:00Z' })).toEqual(remote)
    expect(mergeMetaValue({ kind: 'accent', local, remote, localAt: '2026-09-30T11:00:00Z', remoteAt: '2026-09-30T11:00:00Z' })).toEqual(local)
  })
})

describe('body — «Вес и замеры»', () => {
  const rec = (id, at, weight) => ({ id, date: '2026-10-27', weight, at })
  it('записи двух устройств объединяются, а не перетираются по LWW', () => {
    const local = { entries: [rec('a', '2026-10-27T07:00:00Z', 82.3)] }
    const remote = { entries: [rec('b', '2026-10-27T08:00:00Z', 82.1)] }
    const v = mergeMetaValue({ kind: 'body', local, remote, localAt: '2026-10-27T07:00:00Z', remoteAt: '2026-10-27T08:00:00Z' })
    expect(v.entries.map((e) => e.id).sort()).toEqual(['a', 'b'])
  })
  it('planMetaSync: слитое отличается от сервера — уедет наверх', () => {
    const local = { entries: [rec('a', '2026-10-27T07:00:00Z', 82.3)] }
    const remote = { entries: [rec('b', '2026-10-27T08:00:00Z', 82.1)] }
    const p = planMetaSync({ kind: 'body', local, remote, localAt: '2026-10-27T07:00:00Z', remoteAt: '2026-10-27T08:00:00Z', hasRemote: true, now: NOW })
    expect(p.dirty).toBe(1)
    expect(p.write).toBe(true)
  })
})
