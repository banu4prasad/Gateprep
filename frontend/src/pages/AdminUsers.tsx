import Layout from '../components/shared/Layout'
import useAdminUsers from '../hooks/useAdminUsers'
import UsersTableSkeleton from '../components/admin/UsersTableSkeleton'
import ErrorState from '../components/shared/ErrorState'
import PasswordReauthDialog from '../components/admin/PasswordReauthDialog'
import ResetLinkDialog from '../components/admin/ResetLinkDialog'
import UsersHeader from '../components/admin/UsersHeader'
import UsersSearchBar from '../components/admin/UsersSearchBar'
import DesktopUsersTable from '../components/admin/DesktopUsersTable'
import MobileUsersList from '../components/admin/MobileUsersList'
import type { ReactElement } from 'react'

export default function AdminUsers(): ReactElement {
  const {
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
  } = useAdminUsers()

  return (
    <Layout>
      <div className="flex flex-col gap-6 animate-fade-in">
        <UsersHeader totalUsers={totalUsers} pendingUsers={pendingUsers} reload={reload} />
        
        <UsersSearchBar searchInput={searchInput} setSearchInput={setSearchInput} />

        {loading ? (
          <UsersTableSkeleton />
        ) : error ? (
          <ErrorState
            title="Couldn't load users"
            message="Please check your connection and try again."
            onRetry={() => void reload()}
          />
        ) : (
          <>
            <DesktopUsersTable
              users={users}
              updating={updating}
              changeRole={changeRole}
              toggleStatus={toggleStatus}
              createResetLink={createResetLink}
              pageIndex={pageIndex}
              showingFrom={showingFrom}
              showingTo={showingTo}
              totalUsers={totalUsers}
              hasPagination={hasPagination}
              hasMore={hasMore}
              goToPreviousPage={goToPreviousPage}
              goToNextPage={goToNextPage}
            />

            <MobileUsersList
              users={users}
              updating={updating}
              changeRole={changeRole}
              toggleStatus={toggleStatus}
              createResetLink={createResetLink}
              pageIndex={pageIndex}
              showingFrom={showingFrom}
              showingTo={showingTo}
              totalUsers={totalUsers}
              hasPagination={hasPagination}
              hasMore={hasMore}
              goToPreviousPage={goToPreviousPage}
              goToNextPage={goToNextPage}
            />
          </>
        )}

        <PasswordReauthDialog
          open={Boolean(resetTarget)}
          loading={Boolean(resetTarget && updating[`reset-${resetTarget.id}`])}
          targetLabel={resetTarget ? `${resetTarget.full_name} (${resetTarget.email})` : undefined}
          onCancel={cancelResetReauth}
          onConfirm={confirmCreateResetLink}
        />

        <ResetLinkDialog
          resetLink={resetLink}
          onClose={() => setResetLink(null)}
          onCopy={copyResetLink}
        />
      </div>
    </Layout>
  )
}
