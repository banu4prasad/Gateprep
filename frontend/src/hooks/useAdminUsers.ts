import { useCallback, useEffect, useMemo, useState } from 'react'
import useSWR from 'swr'
import toast from 'react-hot-toast'
import { getApiErrorDetail } from '@/lib/apiError'
import { adminAPI, fetcher } from '../api/api'
import type { Dispatch, SetStateAction } from 'react'
import type { AdminRole, AdminUser, AdminUsersResponse, PasswordResetResponse } from '@/types/api'

export interface AdminUsersResult {
  pageIndex: number
  users: AdminUser[]
  loading: boolean
  error: unknown
  totalUsers: number
  pendingUsers: number
  searchInput: string
  setSearchInput: Dispatch<SetStateAction<string>>
  updating: Record<string | number, boolean>
  resetTarget: AdminUser | null
  resetLink: PasswordResetResponse | null
  setResetLink: Dispatch<SetStateAction<PasswordResetResponse | null>>
  reload: () => Promise<AdminUsersResponse | undefined>
  changeRole: (userId: number, role: AdminRole) => Promise<void>
  toggleStatus: (userId: number) => Promise<void>
  createResetLink: (userId: number) => void
  cancelResetReauth: () => void
  confirmCreateResetLink: (adminPassword: string) => Promise<void>
  copyResetLink: () => Promise<void>
  goToPreviousPage: () => void
  goToNextPage: () => void
  showingFrom: number
  showingTo: number
  hasPagination: boolean
  hasMore: boolean
}
export default function useAdminUsers(): AdminUsersResult {
  const [pageIndex, setPageIndex] = useState(0)
  const [pageCursors, setPageCursors] = useState<(string | null)[]>([null])
  const [searchInput, setSearchInput] = useState('')
  const [searchQuery, setSearchQuery] = useState('')
  const [updating, setUpdating] = useState<Record<string | number, boolean>>({})
  const [resetTarget, setResetTarget] = useState<AdminUser | null>(null)
  const [resetLink, setResetLink] = useState<PasswordResetResponse | null>(null)

  const limit = 50

  useEffect(() => {
    const timer = setTimeout(() => {
      setSearchQuery(searchInput.trim())
      setPageIndex(0)
      setPageCursors([null])
    }, 300)

    return () => clearTimeout(timer)
  }, [searchInput])

  const currentCursor = pageCursors[pageIndex]
  const params = new URLSearchParams({ limit: String(limit) })

  if (currentCursor) params.set('cursor', currentCursor)
  if (searchQuery) params.set('q', searchQuery)

  const { data: usersData, isLoading: loading, error, mutate } = useSWR<AdminUsersResponse>(`/admin/users?${params.toString()}`, fetcher)
  const safeUsersData = usersData || {}
  const users = usersData?.items || []
  const usersById = useMemo(() => new Map(users.map(user => [user.id, user])), [users])
  const totalUsers = usersData?.total || 0
  const pendingUsers = usersData?.pending_count || 0
  const aspirantsCount = usersData?.aspirants_count || 0
  const hasPagination = totalUsers > limit
  const hasMore = usersData?.has_more ?? false
  const showingFrom = totalUsers === 0 ? 0 : pageIndex * limit + 1
  const showingTo = Math.min(pageIndex * limit + users.length, totalUsers)

  const reload = useCallback(() => mutate(), [mutate])

  const changeRole = useCallback(async (userId: number, role: AdminRole) => {
    const oldRole = usersById.get(userId)?.role
    if (oldRole === role) return

    setUpdating(u => ({ ...u, [userId]: true }))
    try {
      let pendingDelta = 0
      let aspirantsDelta = 0

      if (oldRole === 'user') pendingDelta--
      else if (oldRole === 'aspirant') aspirantsDelta--

      if (role === 'user') pendingDelta++
      else if (role === 'aspirant') aspirantsDelta++

      const optimisticData = (previous: AdminUsersResponse | undefined): AdminUsersResponse => {
        if (!previous) {
          return {
            items: [],
            total: 0,
            pending_count: 0,
            aspirants_count: 0,
            limit,
            has_more: false,
            next_cursor: null,
          }
        }
        return {
          ...previous,
          items: previous.items.map(u => (u.id === userId ? { ...u, role } : u)),
          pending_count: Math.max(0, previous.pending_count + pendingDelta),
          aspirants_count: Math.max(0, previous.aspirants_count + aspirantsDelta),
        }
      }

      await mutate(
        adminAPI.updateRole(userId, role).then(() => undefined),
        {
          optimisticData,
          populateCache: false,
          rollbackOnError: true,
          revalidate: true,
        }
      )
      toast.success(`Role updated to ${role}`)
    } catch (err) {
      toast.error(getApiErrorDetail(err) || 'Failed to update role')
    } finally {
      setUpdating(u => ({ ...u, [userId]: false }))
    }
  }, [usersById, mutate])

  const toggleStatus = useCallback(async (userId: number) => {
    const current = usersById.get(userId)
    if (!current) return
    // Send the target state, not a flip: retries and concurrent admins stay idempotent.
    const nextActive = !current.is_active

    setUpdating(u => ({ ...u, [userId]: true }))
    try {
      const optimisticData = (previous: AdminUsersResponse | undefined): AdminUsersResponse => {
        if (!previous) {
          return {
            items: [],
            total: 0,
            pending_count: 0,
            aspirants_count: 0,
            limit,
            has_more: false,
            next_cursor: null,
          }
        }
        return {
          ...previous,
          items: previous.items.map(u => (u.id === userId ? { ...u, is_active: nextActive } : u)),
        }
      }

      await mutate(
        adminAPI.setStatus(userId, nextActive).then(() => undefined),
        {
          optimisticData,
          populateCache: false,
          rollbackOnError: true,
          revalidate: true,
        }
      )
      toast.success('Status updated')
    } catch (err) {
      toast.error(getApiErrorDetail(err) || 'Failed to update status')
    } finally {
      setUpdating(u => ({ ...u, [userId]: false }))
    }
  }, [usersById, mutate])

  const createResetLink = useCallback((userId: number) => {
    const target = usersById.get(userId) ?? null
    setResetTarget(target)
  }, [usersById])

  const cancelResetReauth = useCallback(() => {
    setResetTarget(null)
  }, [])

  const confirmCreateResetLink = useCallback(async (adminPassword: string) => {
    if (!resetTarget) return
    const userId = resetTarget.id
    const key = `reset-${userId}`
    setUpdating(u => ({ ...u, [key]: true }))
    try {
      const res = await adminAPI.createPasswordReset(userId, adminPassword)
      setResetTarget(null)
      setResetLink(res.data)

      try {
        await navigator.clipboard.writeText(res.data.reset_url)
        toast.success('Reset link created & copied to clipboard')
      } catch {
        toast.success('Reset link created — copy it from the dialog')
      }
    } catch (err) {
      toast.error(getApiErrorDetail(err) || 'Failed to create reset link')
    } finally {
      setUpdating(u => ({ ...u, [key]: false }))
    }
  }, [resetTarget])

  const copyResetLink = useCallback(async () => {
    if (!resetLink?.reset_url) return

    try {
      await navigator.clipboard.writeText(resetLink.reset_url)
      toast.success('Reset link copied')
    } catch {
      toast.error('Could not copy link')
    }
  }, [resetLink])

  const goToPreviousPage = useCallback(() => setPageIndex(i => Math.max(0, i - 1)), [])
  const goToNextPage = useCallback(() => {
    if (!usersData?.next_cursor) return

    setPageCursors(cursors => [
      ...cursors.slice(0, pageIndex + 1),
      usersData.next_cursor,
    ])
    setPageIndex(i => i + 1)
  }, [usersData?.next_cursor, pageIndex])

  return {
    pageIndex,
    users,
    loading,
    error,
    totalUsers,
    pendingUsers,
    searchInput,
    setSearchInput,
    updating,
    resetTarget,
    resetLink,
    setResetLink,
    reload,
    changeRole,
    toggleStatus,
    createResetLink,
    cancelResetReauth,
    confirmCreateResetLink,
    copyResetLink,
    goToPreviousPage,
    goToNextPage,
    showingFrom,
    showingTo,
    hasPagination,
    hasMore,
  }
}
