export type SongSource = 'local' | 'online'

export interface Song {
  id: number | string
  title: string
  artist: string
  album: string
  duration: number
  cover_url: string
  bg_url: string
  bg_video_url: string
  stream_url: string
  has_lyric: boolean
  source: SongSource
  online_id?: string
}

export interface ApiSong {
  id: number
  title: string
  artist: string
  album: string
  duration: number
  cover_url: string
  bg_url: string
  bg_video_url: string
  stream_url: string
  has_lyric: boolean
}

export interface ChorusMarker {
  id: number
  song_id: number
  start_time: number
  end_time: number
  image_url: string
  video_url: string
  spectrum_color: string
  lyric_color: string
  hide_lyrics: string
  hide_info: string
  hide_controls: string
  video_delay: number
  spectrum_mode: string
  lyric_pos: string
  lyric_dist: number
  progress_pos: string
  info_pos: string
  info_dist: number
}

export type ChorusInput = Partial<Omit<ChorusMarker, 'id' | 'song_id'>>

export interface OnlineTrack {
  id: string
  title: string
  artist: string
  album: string
  duration: number
  cover_url: string
  source: string
  url: string
}

const jsonHeaders = { Accept: 'application/json' }

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { ...init, headers: { ...jsonHeaders, ...(init?.headers ?? {}) } })
  const text = await res.text()
  let data: unknown = null
  let parsed = false
  if (text) {
    try {
      data = JSON.parse(text)
      parsed = true
    } catch {
      parsed = false
    }
  }
  if (!res.ok) {
    const bag = (data ?? {}) as { detail?: unknown; error?: unknown }
    const detail = bag.detail || bag.error || `${res.status} ${res.statusText}`
    throw new Error(String(detail))
  }
  if (!parsed) {
    throw new Error(`响应不是有效的 JSON（${res.status} ${res.statusText}）`)
  }
  if (data && typeof data === 'object' && (data as { ok?: unknown }).ok === false) {
    const bag = data as { detail?: unknown; error?: unknown }
    const detail = bag.detail || bag.error || '请求失败'
    throw new Error(String(detail))
  }
  return data as T
}

export async function fetchSongs(q = '', sort = 'id_asc'): Promise<ApiSong[]> {
  const params = new URLSearchParams()
  if (q.trim()) params.set('q', q.trim())
  if (sort) params.set('sort', sort)
  const data = await request<{ songs: ApiSong[] }>(`/api/songs?${params.toString()}`)
  return data.songs ?? []
}

export async function fetchLyrics(id: number | string, source: SongSource, onlineId?: string) {
  const url = source === 'online'
    ? `/api/online/lyric?id=${encodeURIComponent(onlineId ?? String(id))}`
    : `/api/songs/${id}/lyric`
  return request<{ lrc: string; yrc: string }>(url)
}

export async function fetchChorus(id: number | string): Promise<ChorusMarker[]> {
  try {
    const data = await request<{ markers: ChorusMarker[] }>(`/api/songs/${id}/chorus`)
    return data.markers ?? []
  } catch {
    return []
  }
}

export async function searchOnline(q: string, page = 1): Promise<{ tracks: OnlineTrack[]; total: number }> {
  const params = new URLSearchParams({ q, page: String(page), limit: '20' })
  return request<{ tracks: OnlineTrack[]; total: number }>(`/api/online/search?${params.toString()}`)
}

export async function fetchSettings(): Promise<Record<string, string>> {
  const data = await request<{ settings: Record<string, string> }>('/api/settings')
  return data.settings ?? {}
}

// ------------------------------------------------------------ admin client

const ADMIN_TOKEN_KEY = 'mw-admin-token'

export function adminToken(): string {
  try {
    return localStorage.getItem(ADMIN_TOKEN_KEY) || ''
  } catch {
    return ''
  }
}

export function setAdminToken(token: string) {
  try {
    if (token) localStorage.setItem(ADMIN_TOKEN_KEY, token)
    else localStorage.removeItem(ADMIN_TOKEN_KEY)
  } catch {
    /* storage may be unavailable */
  }
}

async function adminRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const token = adminToken()
  const headers: Record<string, string> = { ...(init?.headers as Record<string, string> | undefined) }
  if (token) headers.Authorization = `Bearer ${token}`
  return request<T>(url, { ...init, headers })
}

export async function adminLogin(username: string, password: string): Promise<void> {
  const data = await request<{ token: string }>('/api/admin/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  })
  setAdminToken(data.token)
}

export async function adminFetchSongs(): Promise<ApiSong[]> {
  const data = await adminRequest<{ songs: ApiSong[] }>('/api/admin/songs')
  return data.songs ?? []
}

export type SongPatch = Partial<Pick<ApiSong, 'title' | 'artist' | 'album' | 'duration' | 'cover_url' | 'bg_url' | 'bg_video_url'>> & {
  sort_order?: number
}

export async function adminUpdateSong(id: number, patch: SongPatch): Promise<ApiSong> {
  const data = await adminRequest<{ song: ApiSong }>(`/api/admin/songs/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  })
  return data.song
}

export async function adminFetchSettings(): Promise<{ settings: Record<string, string>; fields: Record<string, string> }> {
  return adminRequest<{ settings: Record<string, string>; fields: Record<string, string> }>('/api/admin/settings')
}

export async function adminSaveSettings(settings: Record<string, string>): Promise<Record<string, string>> {
  const data = await adminRequest<{ settings: Record<string, string> }>('/api/admin/settings', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ settings }),
  })
  return data.settings ?? {}
}

export async function adminFetchChorus(songId: number): Promise<ChorusMarker[]> {
  const data = await adminRequest<{ markers: ChorusMarker[] }>(`/api/admin/songs/${songId}/chorus`)
  return data.markers ?? []
}

export async function adminAddChorus(songId: number, marker: ChorusInput): Promise<ChorusMarker> {
  const data = await adminRequest<{ marker: ChorusMarker }>(`/api/admin/songs/${songId}/chorus`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(marker),
  })
  return data.marker
}

export async function adminUpdateChorus(id: number, marker: ChorusInput): Promise<ChorusMarker> {
  const data = await adminRequest<{ marker: ChorusMarker }>(`/api/admin/chorus/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(marker),
  })
  return data.marker
}

export async function adminDeleteChorus(id: number): Promise<void> {
  await adminRequest<{ ok: boolean }>(`/api/admin/chorus/${id}`, { method: 'DELETE' })
}
