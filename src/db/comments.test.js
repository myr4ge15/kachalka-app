// Обвязка кэша комментариев (db/comments.js) на fake-indexeddb: после отправки, правки, ❤️
// и удаления снимки Ленты и профиля участника меняются сразу, свежие правки накладываются
// на опоздавший ответ сервера (покрытие тестами 20.10.2026: было 26 % строк).
import '../test/idbHarness.js' // ПЕРВЫМ: fake-indexeddb до Dexie
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { closeUserDb, openUserDb, db, getMeta, setMeta } from './local.js'
import { uniqueUserId } from '../test/idbHarness.js'

const api = vi.hoisted(() => ({}))
vi.mock('./supabase.js', () => ({
  hasSession: async () => true,
  serverIdentity: () => api.identity(),
  supabase: { rpc: (...args) => api.rpc(...args) },
}))
vi.mock('../lib/comments.js', async (orig) => ({
  ...(await orig()),
  addComment: (...a) => api.addComment(...a),
  editComment: (...a) => api.editComment(...a),
  reactComment: (...a) => api.reactComment(...a),
  deleteComment: (...a) => api.deleteComment(...a),
}))
const { loadComments, postComment, updateComment, setCommentReaction, removeComment, overlayRecentComments, resetRecentComments, refreshCommentThread, loadCommentMentionFriends } =
  await import('./comments.js')

const OLD = { id: 'c0', workout_id: 'w1', body: 'старый', created_at: '2026-10-19T09:00:00Z', like_count: 0, liked: false }
const NEW = { id: 'c1', workout_id: 'w1', body: 'новый', created_at: '2026-10-19T10:00:00Z', like_count: 0, liked: false }

beforeEach(async () => {
  await openUserDb(uniqueUserId())
  resetRecentComments()
  Object.assign(api, {
    addComment: vi.fn(async () => NEW),
    editComment: vi.fn(async () => ({ body: 'исправил', edited_at: '2026-10-19T11:00:00Z' })),
    reactComment: vi.fn(async () => ({ reactions: { heart: 1 }, my_reaction: 'heart', like_count: 1, liked: true })),
    deleteComment: vi.fn(async () => true),
  })
  await db.feed.put({ id: 'w1', user_id: 'owner', comments: [OLD] })
  await setMeta('member_owner', { items: [{ id: 'w1', comments: [OLD] }, { id: 'w2', comments: [] }] }, db)
})
afterEach(async () => { await closeUserDb() })

const feedComments = async () => (await db.feed.get('w1')).comments
const memberComments = async () => (await getMeta('member_owner', db)).items.find((i) => i.id === 'w1').comments

describe('db/comments', () => {
  it('сохраняет отметки витрины и читает прежний контракт без новой RPC', async () => {
    api.rpc = vi.fn().mockResolvedValueOnce({ data: [{ ...OLD, mentioned_me: true, last_reaction_at: NEW.created_at }] })
      .mockResolvedValueOnce({ error: { code: 'PGRST202' } }).mockResolvedValueOnce({ data: [OLD] })
    expect((await loadComments(['w1'])).get('w1')[0]).toMatchObject({ mentioned_me: true, last_reaction_at: NEW.created_at })
    expect((await loadComments(['w1'])).get('w1')[0].id).toBe('c0')
    expect(api.rpc).toHaveBeenLastCalledWith('comments_for', { p_workout_ids: ['w1'] })
  })
  it('загружает друзей для данной тренировки и переживает старый сервер', async () => {
    vi.stubGlobal('navigator', { onLine: true })
    try {
      const friends = [{ user_id: 'friend', name: 'Кира' }]
      api.rpc = vi.fn().mockResolvedValueOnce({ data: friends }).mockResolvedValueOnce({ error: { code: 'PGRST202' } })
      expect(await loadCommentMentionFriends('me', 'w1')).toEqual(friends)
      expect(api.rpc).toHaveBeenCalledExactlyOnceWith('comment_mention_friends', { p_workout_id: 'w1' })
      expect(await loadCommentMentionFriends('me', 'w1')).toEqual([])
      navigator.onLine = false
      expect(await loadCommentMentionFriends('me', 'w1')).toEqual([])
      expect(api.rpc).toHaveBeenCalledTimes(2)
    } finally {
      vi.unstubAllGlobals()
    }
  })
  it('обновляет открытую ветку в обоих кэшах, а пустой ответ без подтвержденной сессии оставляет прежние данные', async () => {
    vi.stubGlobal('navigator', { onLine: true })
    try {
      api.rpc = vi.fn().mockResolvedValueOnce({ data: [OLD, NEW] }).mockResolvedValueOnce({ data: [] })
      api.identity = vi.fn(async () => ({ id: null, known: true }))
      const params = { userId: 'me', workoutId: 'w1', ownerId: 'owner', signal: new AbortController().signal }
      await refreshCommentThread(params)
      expect(api.rpc).toHaveBeenCalledWith('comments_for_viewer', { p_workout_ids: ['w1'] })
      expect((await feedComments()).map((c) => c.id)).toEqual(['c0', 'c1'])
      expect((await memberComments()).map((c) => c.id)).toEqual(['c0', 'c1'])
      await refreshCommentThread(params)
      expect((await feedComments()).map((c) => c.id)).toEqual(['c0', 'c1'])
    } finally {
      vi.unstubAllGlobals()
    }
  })
  it('новый комментарий попадает в старые снимки без поля comments', async () => {
    await db.feed.put({ id: 'w1', user_id: 'owner' })
    await setMeta('member_owner', { items: [{ id: 'w1' }] }, db)
    await postComment({ userId: 'me', workoutId: 'w1', ownerId: 'owner', text: 'новый' })
    expect(await feedComments()).toEqual([NEW])
    expect(await memberComments()).toEqual([NEW])
    const late = [{ id: 'w1' }]
    overlayRecentComments(late)
    expect(late[0].comments).toEqual([NEW])
  })
  it('отправка: комментарий сразу в Ленте и в профиле автора тренировки', async () => {
    const c = await postComment({ userId: 'me', workoutId: 'w1', ownerId: 'owner', text: 'новый', replyTo: { id: 'c0' } })
    expect(c).toBe(NEW)
    expect(api.addComment).toHaveBeenCalledWith('me', 'w1', 'новый', 'c0')
    expect((await feedComments()).map((x) => x.id)).toEqual(['c0', 'c1'])
    expect((await memberComments()).map((x) => x.id)).toEqual(['c0', 'c1'])
  })

  it('опрос, ушедший до отправки, не «съедает» новый комментарий', async () => {
    await postComment({ userId: 'me', workoutId: 'w1', ownerId: 'owner', text: 'новый' })
    const stale = [{ id: 'w1', comments: [OLD] }, { id: 'w9', comments: [] }]
    overlayRecentComments(stale)
    expect(stale[0].comments.map((x) => x.id)).toEqual(['c0', 'c1'])
    expect(stale[1].comments).toEqual([])
  })

  it('правка и ❤️ — полями поверх, остальное не трогаем; поверх опоздавшего ответа тоже', async () => {
    await updateComment({ userId: 'me', comment: OLD, ownerId: 'owner', text: 'исправил' })
    await setCommentReaction({ userId: 'me', comment: OLD, ownerId: 'owner', kind: 'heart' })
    expect(api.reactComment).toHaveBeenCalledWith('me', 'c0', 'heart')
    expect((await feedComments())[0]).toMatchObject({ id: 'c0', body: 'исправил', like_count: 1, liked: true, my_reaction: 'heart', created_at: OLD.created_at })
    expect((await memberComments())[0]).toMatchObject({ body: 'исправил', liked: true })
    const stale = [{ id: 'w1', comments: [OLD] }]
    overlayRecentComments(stale)
    expect(stale[0].comments[0]).toMatchObject({ body: 'исправил', edited_at: '2026-10-19T11:00:00Z', like_count: 1 })
  })

  it('удаление убирает из кэшей и из опоздавшего ответа; отменяет недавнюю отправку', async () => {
    await postComment({ userId: 'me', workoutId: 'w1', ownerId: 'owner', text: 'новый' })
    await removeComment({ userId: 'me', comment: NEW, ownerId: 'owner' })
    await removeComment({ userId: 'me', comment: OLD, ownerId: 'owner' })
    expect(await feedComments()).toEqual([])
    expect(await memberComments()).toEqual([])
    const stale = [{ id: 'w1', comments: [OLD, NEW] }]
    overlayRecentComments(stale)
    expect(stale[0].comments).toEqual([])
  })

  it('свежие правки живут 2 минуты, потом верим серверу', async () => {
    await postComment({ userId: 'me', workoutId: 'w1', ownerId: 'owner', text: 'новый' })
    const stale = [{ id: 'w1', comments: [OLD] }]
    overlayRecentComments(stale, Date.now() + 3 * 60 * 1000)
    expect(stale[0].comments.map((x) => x.id)).toEqual(['c0'])
  })

  it('без профиля участника в кэше и без ownerId — правится только Лента', async () => {
    await postComment({ userId: 'me', workoutId: 'w1', ownerId: null, text: 'новый' })
    expect((await memberComments()).map((x) => x.id)).toEqual(['c0'])
    await postComment({ userId: 'me', workoutId: 'w1', ownerId: 'nobody', text: 'новый' })
    expect(await getMeta('member_nobody', db)).toBeFalsy()
  })

  it('ошибка сервера — кэши не трогаем, ошибку отдаем экрану', async () => {
    api.addComment.mockRejectedValue(new Error('Слишком много комментариев'))
    await expect(postComment({ userId: 'me', workoutId: 'w1', ownerId: 'owner', text: 'x' })).rejects.toThrow('Слишком много')
    expect((await feedComments()).map((x) => x.id)).toEqual(['c0'])
  })
})
