'use client'

import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import toast from 'react-hot-toast'
import api from './api'
import { authService, type LoginCredentials, type RegisterCredentials } from './auth'
import type {
  AdCopyResult,
  AnalyticsSummary,
  Campaign,
  CreateCampaignData,
  Job,
  Log,
  Media,
  Pagination,
  Platform,
  PlatformProviders,
  StatusOverview,
} from '@/types'

/** Query keys. Invalidating a prefix (e.g. keys.campaigns) refreshes every query under it. */
export const keys = {
  me: ['me'] as const,
  platforms: ['platforms'] as const,
  providers: ['platforms', 'providers'] as const,
  connected: ['platforms', 'connected'] as const,
  campaigns: ['campaigns'] as const,
  media: ['media'] as const,
  analytics: ['analytics'] as const,
  status: ['status'] as const,
  ai: ['ai', 'status'] as const,
}

/* ------------------------------------------------------------------ auth */

/** The signed-in user, or null. This is the single source of truth for "am I logged in". */
export const useMe = () =>
  useQuery({ queryKey: keys.me, queryFn: authService.getCurrentUser, staleTime: 5 * 60_000, retry: false })

export function useLogin() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (credentials: LoginCredentials) => authService.login(credentials),
    onSuccess: (user) => qc.setQueryData(keys.me, user),
  })
}

export const useRegister = () =>
  useMutation({ mutationFn: (credentials: RegisterCredentials) => authService.register(credentials) })

export function useLogout() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: () => authService.logout(),
    onSettled: () => qc.clear(), // nothing from this session may survive in the cache
  })
}

/* ------------------------------------------------------------- platforms */

export const usePlatforms = () =>
  useQuery({
    queryKey: keys.platforms,
    queryFn: async () => (await api.get('/api/platforms')).data.platforms as Platform[],
  })

export const useConnectedPlatforms = () =>
  useQuery({
    queryKey: keys.connected,
    queryFn: async () => (await api.get('/api/platforms/connected')).data.platforms as Platform[],
  })

export const useProviders = () =>
  useQuery({
    queryKey: keys.providers,
    queryFn: async () => (await api.get('/api/platforms/providers')).data as PlatformProviders,
    staleTime: 10 * 60_000,
  })

export const useAiStatus = () =>
  useQuery({
    queryKey: keys.ai,
    queryFn: async () => (await api.get('/api/ai/status')).data as { enabled: boolean; model: string },
    staleTime: 10 * 60_000,
    retry: false,
  })

/* ------------------------------------------------------------- campaigns */

/**
 * Something is in flight for this campaign. Note: a platform with status "pending" only means "not
 * published yet" for a draft; it counts as in flight once the campaign itself is "publishing".
 */
export const isCampaignBusy = (c: Campaign) =>
  c.status === 'publishing' ||
  Boolean(c.pending_status) ||
  (c.platforms || []).some((p) => p.status === 'processing' || p.status === 'retrying')

export interface CampaignListParams {
  q: string
  status: string
  sort: string
  order: 'asc' | 'desc'
  page: number
  pageSize: number
}

/** One page of campaigns. Re-polls every 2.5 s while anything is publishing or switching on/off. */
export function useCampaigns(params: CampaignListParams) {
  return useQuery({
    queryKey: [...keys.campaigns, params],
    queryFn: async () => {
      const qs = new URLSearchParams({
        limit: String(params.pageSize),
        offset: String(params.page * params.pageSize),
        sort: params.sort,
        order: params.order,
      })
      if (params.q) qs.set('q', params.q)
      if (params.status !== 'all') qs.set('status', params.status)
      return (await api.get(`/api/campaigns?${qs}`)).data as { campaigns: Campaign[]; pagination: Pagination }
    },
    staleTime: 0, // a list is always revalidated when you open it (it still renders instantly from cache)
    placeholderData: keepPreviousData, // keep the old page on screen while the next one loads
    refetchInterval: (query) => (query.state.data?.campaigns.some(isCampaignBusy) ? 2500 : false),
  })
}

export function useCreateCampaign() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ data, publish }: { data: CreateCampaignData; publish: boolean }) => {
      const created = (await api.post('/api/campaigns', data)).data.campaign as Campaign
      if (publish) await api.post(`/api/campaigns/${created.id}/publish`, {})
      return created
    },
    onSuccess: (_created, { publish }) => {
      toast.success(publish ? 'Publishing started' : 'Draft saved')
      qc.invalidateQueries({ queryKey: keys.campaigns })
      qc.invalidateQueries({ queryKey: keys.status })
    },
  })
}

export function useCampaignAction() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, action }: { id: string; action: 'publish' | 'activate' | 'pause' }) =>
      (await api.post(`/api/campaigns/${id}/${action}`, {})).data as { message?: string },
    onSuccess: (data) => {
      if (data.message) toast.success(data.message)
      qc.invalidateQueries({ queryKey: keys.campaigns })
      qc.invalidateQueries({ queryKey: keys.status })
    },
  })
}

export function useDeleteCampaign() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (id: string) => (await api.delete(`/api/campaigns/${id}`)).data as { warning?: string },
    onSuccess: (data) => {
      if (data.warning) toast(data.warning, { duration: 8000 })
      qc.invalidateQueries({ queryKey: keys.campaigns })
      qc.invalidateQueries({ queryKey: keys.status })
      qc.invalidateQueries({ queryKey: keys.analytics })
    },
  })
}

export function useDuplicateCampaign() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, newTitle }: { id: string; newTitle: string }) =>
      api.post(`/api/campaigns/${id}/duplicate`, { newTitle }),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.campaigns }),
  })
}

/* ----------------------------------------------------------------- media */

const MEDIA_PAGE = 24

/** The media library, loaded a page at a time ("Load more"). */
export function useMediaLibrary() {
  return useInfiniteQuery({
    queryKey: [...keys.media, 'library'],
    initialPageParam: 0,
    queryFn: async ({ pageParam }) =>
      (await api.get(`/api/media?limit=${MEDIA_PAGE}&offset=${pageParam}`)).data as {
        media: Media[]
        pagination: Pagination
      },
    getNextPageParam: (last) =>
      last.pagination.hasMore ? last.pagination.offset + last.pagination.limit : undefined,
  })
}

/** Up to 100 recent files for pickers (e.g. when building a campaign). */
export const useMediaPicker = () =>
  useQuery({
    queryKey: [...keys.media, 'picker'],
    queryFn: async () =>
      (await api.get('/api/media?limit=100&sort=created_at&order=desc')).data.media as Media[],
  })

export function useUploadMedia() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (file: File) => {
      const form = new FormData()
      form.append('file', file)
      return (await api.post('/api/media', form)).data.media as Media
    },
    onSuccess: () => {
      toast.success('Media uploaded successfully!')
      qc.invalidateQueries({ queryKey: keys.media })
    },
  })
}

export function useDeleteMedia() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => api.delete(`/api/media/${id}`),
    onSuccess: () => {
      toast.success('Media deleted')
      qc.invalidateQueries({ queryKey: keys.media })
    },
  })
}

/* ------------------------------------------------------------ AI + stats */

export const useGenerateCopy = () =>
  useMutation({
    mutationFn: async (input: {
      productName: string
      description: string
      audience?: string
      tone: string
      objective: string
    }) => (await api.post('/api/ai/ad-copy', input)).data as AdCopyResult,
  })

export const useAnalytics = (days: number) =>
  useQuery({
    queryKey: [...keys.analytics, days],
    queryFn: async () => (await api.get(`/api/analytics/summary?days=${days}`)).data as AnalyticsSummary,
    placeholderData: keepPreviousData,
  })

export const useOverview = () =>
  useQuery({
    queryKey: [...keys.status, 'overview'],
    queryFn: async () => (await api.get('/api/status/overview')).data as StatusOverview,
  })

export const useJobs = () =>
  useQuery({
    queryKey: [...keys.status, 'jobs'],
    queryFn: async () => (await api.get('/api/status/jobs?limit=100')).data.jobs as Job[],
  })

export const useLogs = () =>
  useQuery({
    queryKey: [...keys.status, 'logs'],
    queryFn: async () => (await api.get('/api/status/logs?limit=100')).data.logs as Log[],
  })

export function useSyncAnalytics() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async () => (await api.post('/api/analytics/sync')).data as { queued: number },
    onSuccess: (data) => {
      if (data.queued === 0) {
        toast('Nothing to sync yet: publish a campaign first.')
        return
      }
      toast.success('Refreshing the numbers from your ad platforms…')
      // The worker needs a few seconds; refresh what it saved
      setTimeout(() => qc.invalidateQueries({ queryKey: keys.analytics }), 6000)
    },
  })
}

export function useRetryJob() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (jobId: string) => api.post(`/api/status/jobs/${jobId}/retry`),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.status }),
  })
}
