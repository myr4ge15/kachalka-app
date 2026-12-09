// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAvatarUrl } from './useAvatarUrl.js'

const auth = vi.hoisted(() => ({ change: null, download: vi.fn(), unsubscribe: vi.fn() }))
vi.mock('../lib/appVersion.js', () => ({ IS_BETA: true }))
vi.mock('../db/local.js', () => ({ db: { name: 'gym_app_00000000-0000-0000-0000-000000000001' } }))
vi.mock('../db/supabase.js', () => ({
  sessionAppUserId: session => session?.id,
  supabase: {
    auth: { onAuthStateChange: cb => {
      auth.change = cb
      return { data: { subscription: { unsubscribe: auth.unsubscribe } } }
    } },
    functions: { invoke: auth.download },
  },
}))
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks() })

it.each(['not a URL', 'https://old.example/unrelated.png', null])('rejects invalid stored paths', url => {
  const { result } = renderHook(() => useAvatarUrl(url))
  expect(result.current).toBeNull()
  expect(auth.download).not.toHaveBeenCalled()
})

it('keeps the initial when Storage denies the download', async () => {
  auth.download.mockRejectedValueOnce(new Error('denied'))
  const { result } = renderHook(() => useAvatarUrl('https://old.example/storage/v1/object/public/avatars/00000000-0000-0000-0000-000000000001/avatar.jpg'))
  act(() => auth.change('INITIAL_SESSION', { id: '00000000-0000-0000-0000-000000000001', access_token: 'current' }))
  await waitFor(() => expect(auth.download).toHaveBeenCalled())
  expect(result.current).toBeNull()
})

it('cancels a queued read when the component closes before the Auth callback settles', async () => {
  const { unmount } = renderHook(() => useAvatarUrl('https://old.example/storage/v1/object/public/avatars/00000000-0000-0000-0000-000000000001/avatar.jpg'))
  act(() => auth.change('INITIAL_SESSION', { id: '00000000-0000-0000-0000-000000000001', access_token: 'current' }))
  unmount()
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(auth.download).not.toHaveBeenCalled()
})

it('uses the authenticated download for a legacy URL and releases it on account switch', async () => {
  const revoke = vi.fn()
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL() { return 'blob:avatar' }
    static revokeObjectURL = revoke
  })
  const path = '00000000-0000-0000-0000-000000000001/avatar.jpg'
  auth.download.mockResolvedValue({ data: new Blob(['test']) })
  const { result, unmount } = renderHook(() => useAvatarUrl('https://old.example/storage/v1/object/public/avatars/' + path + '?v=1'))
  expect(result.current).toBeNull()
  act(() => auth.change('INITIAL_SESSION', { id: '00000000-0000-0000-0000-000000000001', access_token: 'current' }))
  await waitFor(() => expect(result.current).toBe('blob:avatar'))
  expect(auth.download).toHaveBeenCalledWith('avatar-read', expect.objectContaining({
    body: { owner_id: path.split('/')[0] }, headers: { Authorization: 'Bearer current' },
  }))
  act(() => auth.change('SIGNED_IN', { id: path.split('/')[0], access_token: 'current' }))
  expect(result.current).toBe('blob:avatar')
  expect(revoke).not.toHaveBeenCalled()
  act(() => auth.change('SIGNED_IN', { id: 'other' }))
  expect(result.current).toBeNull()
  expect(revoke).toHaveBeenCalledWith('blob:avatar')
  unmount()
  expect(auth.unsubscribe).toHaveBeenCalled()
})
