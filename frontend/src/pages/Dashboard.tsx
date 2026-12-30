import { useMemo } from 'react'
import { Link } from 'react-router-dom'
import Layout from '../components/shared/Layout'
import { useAuth } from '../context/AuthContext'
import useSWR from 'swr'
import { fetcher } from '../api/api'
import type { HistoryItem, InProgressAttempt, TestCatalogItem } from '../types/api'
import { formatDateIN, formatDateTimeIN } from '../utils/dateFormat'
import { BookOpen, ArrowRight, CheckCircle, PlayCircle, TrendingUp } from 'lucide-react'
import clsx from 'clsx'
import { SkeletonBlock, TestCardSkeleton } from '../components/shared/Skeletons'
import ErrorState from '../components/shared/ErrorState'
import TestMetaRow from '../components/shared/TestMetaRow'
import { Card, CardContent, CardHeader, CardTitle, CardDescription, CardFooter } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { BADGE_COLORS } from '@/utils/badgeStyles'

export function getAttemptMap<T extends Pick<HistoryItem, 'test_id'> = HistoryItem>(
  history: T[] = []
): Partial<Record<number, T>> {
  return Object.fromEntries(history.map((item) => [item.test_id, item]))
}

export function getCompletedCount(history: Pick<HistoryItem, 'test_id' | 'status'>[] = []): number {
  const submitted = history.filter((item) => item.status === 'submitted')
  return new Set(submitted.map((item) => item.test_id)).size
}

export function getAttemptPercentage(
  attempt: Pick<HistoryItem, 'score' | 'total_marks'> | null | undefined
): number | null {
  if (!attempt || !attempt.total_marks || Number(attempt.total_marks) <= 0) {
    return null
  }

  return Math.round((Number(attempt.score ?? 0) / Number(attempt.total_marks)) * 100)
}

export function getScoreToneClass(percentage: number): string {
  if (percentage >= 75) {
    return 'bg-[var(--success-text)]/10 border-[var(--success-text)]/20 text-success-text dark:text-success-text'
  }

  if (percentage >= 50) {
    return 'bg-[var(--warning-text)]/10 border-[var(--warning-text)]/20 text-warning-text dark:text-warning-text'
  }

  return 'bg-[var(--destructive)]/10 border-[var(--destructive)]/20 text-destructive dark:text-destructive'
}

function getAverageScore(history: HistoryItem[]): number | null {
  const pcts = history
    .filter(item => item.status === 'submitted')
    .map(item => getAttemptPercentage(item))
    .filter((pct): pct is number => pct !== null)
  if (pcts.length === 0) return null
  return Math.round(pcts.reduce((sum, pct) => sum + pct, 0) / pcts.length)
}

export interface DashboardStatsProps {
  tests: TestCatalogItem[]
  inProgressCount: number
  completedCount: number
  avgScore: number | null
  testsLoading: boolean
  inProgressLoading: boolean
  historyLoading: boolean
  testsError?: boolean
  inProgressError?: boolean
  historyError?: boolean
}

function DashboardStats({
  tests,
  inProgressCount,
  completedCount,
  avgScore,
  testsLoading,
  inProgressLoading,
  historyLoading,
  testsError = false,
  inProgressError = false,
  historyError = false,
}: DashboardStatsProps) {
  const stats = [
    { label: 'Tests Available', value: testsError ? '—' : tests.length, isLoading: testsLoading, icon: BookOpen, color: 'text-primary', bg: 'bg-primary/10' },
    { label: 'In Progress', value: inProgressError ? '—' : inProgressCount, isLoading: inProgressLoading, icon: PlayCircle, color: 'text-warning-text', bg: 'bg-[var(--warning-text)]/10' },
    { label: 'Completed', value: historyError ? '—' : completedCount, isLoading: historyLoading, icon: CheckCircle, color: 'text-success-text', bg: 'bg-[var(--success-text)]/10' },
    { label: 'Avg Score', value: historyError || avgScore === null ? '—' : `${avgScore}%`, isLoading: historyLoading, icon: TrendingUp, color: 'text-primary', bg: 'bg-primary/10' },
  ]

  return (
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
      {stats.map(({ label, value, isLoading, icon: Icon, color, bg }) => (
        <Card key={label} className="border-border">
          <CardContent className="p-3 sm:p-4 flex items-center gap-3">
            <div className={`w-8 h-8 shrink-0 rounded-lg ${bg} flex items-center justify-center`}>
              <Icon size={16} className={color} aria-hidden="true" />
            </div>
            <div className="min-w-0">
              {isLoading ? (
                <SkeletonBlock className="h-5 w-12" />
              ) : (
                <p className="text-xl font-bold text-foreground leading-none transition-colors duration-200">{value}</p>
              )}
              <p className="text-muted-foreground text-xs mt-1 truncate transition-colors duration-200">{label}</p>
            </div>
          </CardContent>
        </Card>
      ))}
    </div>
  )
}

export interface DashboardTestCardProps {
  testItem: TestCatalogItem
  attempt: HistoryItem | undefined
  inProgress?: InProgressAttempt
  done: boolean
  percentage: number | null
}

export function DashboardTestCard({ testItem, attempt, inProgress, done, percentage }: DashboardTestCardProps) {
  const resultTone = percentage !== null ? getScoreToneClass(percentage) : ''

  return (
    <Card key={testItem.id} data-testid="test-card" className="h-full flex flex-col hover:border-primary/50 border-border">
      <CardHeader className="p-3 pb-1.5">
        <div className="flex items-start justify-between gap-2">
          <CardTitle className="text-sm leading-snug text-card-foreground transition-colors duration-200">{testItem.title}</CardTitle>
          {inProgress ? (
            <Badge variant="outline" className={`${BADGE_COLORS.amber} flex-shrink-0`}>In progress</Badge>
          ) : done ? (
            <Badge variant="outline" className={`${BADGE_COLORS.green} flex-shrink-0`}>Done</Badge>
          ) : null}
        </div>
        {testItem.description && <CardDescription className="text-xs line-clamp-2">{testItem.description}</CardDescription>}
      </CardHeader>
      <CardContent className="p-3 pt-0 flex-1 flex flex-col gap-2">
        <div className="mt-auto flex flex-col gap-2">
          <TestMetaRow
            durationMinutes={testItem.duration_minutes}
            questionCount={testItem.question_count}
            totalMarks={testItem.total_marks}
          />
          {inProgress && (
            <div className="px-2.5 py-1.5 rounded-md border border-primary/25 bg-primary/10 text-primary text-xs">
              {inProgress.is_practice
                ? 'Practice attempt · browser-only'
                : `${inProgress.answered_count} / ${inProgress.question_count} answered`}
            </div>
          )}
          {!inProgress && percentage !== null && (
            <div className={clsx('px-2.5 py-1.5 rounded-md border text-xs', resultTone)}>
              Score: {
                // @ts-expect-error TODO(null-safety): percentage implies a present attempt; without one, score access would throw.
                attempt.score?.toFixed(1)
              } / {
                // @ts-expect-error TODO(null-safety): percentage implies a present attempt with truthy total_marks; otherwise access would throw.
                attempt.total_marks
              } ({percentage}%)
            </div>
          )}
        </div>
      </CardContent>
      <CardFooter className="mt-auto border-t-0 bg-transparent p-3 pt-1">
        {inProgress ? (
          <Button asChild className="w-full gap-1.5">
            <Link to={`/tests/${testItem.id}`}>
              <PlayCircle size={15} aria-hidden="true" /> Resume
            </Link>
          </Button>
        ) : done ? (
          <div className="flex gap-2 w-full">
            {attempt?.id != null && (
              <Button asChild variant="outline" className="flex-1 border-primary/30 text-primary hover:bg-primary/10">
                <Link to={`/results/${attempt.id}`}>
                  View Result
                </Link>
              </Button>
            )}
            <Button asChild variant={attempt?.id != null ? 'secondary' : 'outline'} className={attempt?.id != null ? 'flex-1' : 'w-full'}>
              <Link to={`/tests/${testItem.id}`}>
                Retake
              </Link>
            </Button>
          </div>
        ) : (
          <Button asChild variant="outline" className="w-full border-border hover:border-primary/50 hover:text-primary">
            <Link to={`/tests/${testItem.id}`}>
              View Instructions
            </Link>
          </Button>
        )}
      </CardFooter>
    </Card>
  )
}

function InProgressSection({ items }: { items: InProgressAttempt[] }) {
  if (items.length === 0) return null
  return (
    <section aria-labelledby="continue-heading" className="space-y-3">
      <h2 id="continue-heading" className="text-lg font-semibold text-foreground">
        Continue where you left off
      </h2>
      <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
        {items.map(item => (
          <Card key={item.attempt_id} className="border-primary/40 bg-primary/5">
            <CardContent className="p-4 flex flex-col gap-3">
              <div className="flex items-start justify-between gap-2">
                <p className="font-semibold text-sm text-foreground leading-snug">{item.test_title}</p>
                <Badge variant="outline" className="border-primary/30 bg-primary/10 text-primary shrink-0 text-[10px]">
                  Active
                </Badge>
              </div>
              <div className="text-xs text-muted-foreground space-y-1">
                <p>
                  {item.is_practice
                    ? 'Practice attempt · browser-only'
                    : `${item.answered_count} / ${item.question_count} questions answered`}
                </p>
                <p>Expires {formatDateTimeIN(item.expires_at)}</p>
              </div>
              <Button asChild size="sm" className="w-full gap-1.5 mt-auto">
                <Link to={`/tests/${item.test_id}`}>
                  <PlayCircle size={14} aria-hidden="true" /> Resume Attempt
                </Link>
              </Button>
            </CardContent>
          </Card>
        ))}
      </div>
    </section>
  )
}

function RecentActivitySection({
  history,
  testsById,
}: {
  history: HistoryItem[]
  testsById: Partial<Record<number, TestCatalogItem>>
}) {
  const recent = history.filter(item => item.status === 'submitted').slice(0, 5)
  if (recent.length === 0) return null

  return (
    <section aria-labelledby="activity-heading" className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <h2 id="activity-heading" className="text-lg font-semibold text-foreground">
          Recent Activity & Score Trend
        </h2>
        <Link to="/results" className="flex shrink-0 items-center gap-1 text-sm font-medium text-primary hover:underline">
          View all results <ArrowRight size={14} aria-hidden="true" />
        </Link>
      </div>
      <Card className="border-border">
        <CardContent className="p-4 space-y-3">
          {recent.map(item => {
            const pct = getAttemptPercentage(item) ?? 0
            const barColor =
              pct >= 75
                ? 'bg-[var(--success-text)]'
                : pct >= 50
                  ? 'bg-[var(--warning-text)]'
                  : 'bg-destructive'
            const title = testsById[item.test_id]?.title || `Test #${item.test_id}`
            return (
              <Link
                key={item.id}
                to={`/results/${item.id}`}
                className="block group rounded-md p-2 -mx-2 hover:bg-muted/60 transition-colors"
              >
                <div className="flex items-center justify-between gap-3 text-xs mb-1">
                  <span className="font-medium text-foreground truncate group-hover:text-primary transition-colors">
                    {title}
                  </span>
                  <span className="text-muted-foreground shrink-0">
                    {formatDateIN(item.submitted_at)} · <strong className="text-foreground">{pct}%</strong>
                  </span>
                </div>
                <div className="h-1.5 rounded-full bg-border overflow-hidden">
                  <div className={clsx('h-full rounded-full transition-all', barColor)} style={{ width: `${Math.max(2, Math.min(100, pct))}%` }} />
                </div>
              </Link>
            )
          })}
        </CardContent>
      </Card>
    </section>
  )
}

export interface DashboardTestsProps {
  tests: TestCatalogItem[]
  attemptMap: Partial<Record<number, HistoryItem>>
  inProgressMap: Partial<Record<number, InProgressAttempt>>
  isInitialDataLoading: boolean
  testsError?: boolean
  onRetryTests?: () => void
}

function DashboardTests({
  tests,
  attemptMap,
  inProgressMap,
  isInitialDataLoading,
  testsError = false,
  onRetryTests,
}: DashboardTestsProps) {
  const recommended = useMemo(() => {
    const unstarted = tests.filter(t => !attemptMap[t.id] && !inProgressMap[t.id])
    return (unstarted.length > 0 ? unstarted : tests).slice(0, 6)
  }, [tests, attemptMap, inProgressMap])

  if (isInitialDataLoading) {
    return (
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3" aria-label="Loading available tests">
        <TestCardSkeleton />
        <TestCardSkeleton />
        <TestCardSkeleton />
      </div>
    )
  }

  if (testsError) {
    return (
      <ErrorState
        title="Couldn't load tests"
        message="Please check your connection and try again."
        onRetry={onRetryTests}
      />
    )
  }

  if (tests.length === 0) {
    return (
      <Card className="border-border">
        <CardContent className="p-10 text-center flex flex-col items-center">
          <BookOpen size={36} className="text-muted-foreground mb-3" aria-hidden="true" />
          <p className="text-muted-foreground">No tests available yet. Check back later.</p>
        </CardContent>
      </Card>
    )
  }

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
      {recommended.map((testItem) => {
        const attempt = attemptMap[testItem.id]
        const done = attempt?.status === 'submitted'
        const percentage = done ? getAttemptPercentage(attempt) : null

        return (
          <DashboardTestCard
            key={testItem.id}
            testItem={testItem}
            attempt={attempt}
            inProgress={inProgressMap[testItem.id]}
            done={done}
            percentage={percentage}
          />
        )
      })}
    </div>
  )
}

export default function Dashboard() {
  const { user } = useAuth()

  const {
    data: tests = [],
    isLoading: testsLoading,
    error: testsError,
    mutate: mutateTests,
  } = useSWR<TestCatalogItem[]>('/tests', fetcher)
  const {
    data: history = [],
    isLoading: historyLoading,
    error: historyError,
    mutate: mutateHistory,
  } = useSWR<HistoryItem[]>('/tests/my/history', fetcher)
  const {
    data: inProgressData = [],
    isLoading: inProgressLoading,
    error: inProgressError,
    mutate: mutateInProgress,
  } = useSWR<InProgressAttempt[]>('/tests/my/in-progress', fetcher)

  const inProgress = Array.isArray(inProgressData) ? inProgressData : []
  const isInitialDataLoading = testsLoading || historyLoading

  const retryAll = () => {
    if (testsError) void mutateTests()
    if (historyError) void mutateHistory()
    if (inProgressError) void mutateInProgress()
  }

  const attemptMap = useMemo(() => getAttemptMap(history), [history])
  const inProgressMap = useMemo(
    () => Object.fromEntries(inProgress.map(item => [item.test_id, item])),
    [inProgress],
  )
  const testsById = useMemo(
    () => Object.fromEntries(tests.map(item => [item.id, item])),
    [tests],
  )
  const completedCount = useMemo(() => getCompletedCount(history), [history])
  const avgScore = useMemo(() => getAverageScore(history), [history])

  return (
    <Layout>
      <div className="flex flex-col gap-7 animate-fade-in">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold text-foreground transition-colors duration-200">
            Hello, {user?.full_name?.split(' ')[0]}
          </h1>
          <p className="text-muted-foreground mt-1 transition-colors duration-200">
            Pick up where you left off or choose your next mock test.
          </p>
        </div>

        <DashboardStats
          tests={tests}
          inProgressCount={inProgress.length}
          completedCount={completedCount}
          avgScore={avgScore}
          testsLoading={testsLoading}
          inProgressLoading={inProgressLoading}
          historyLoading={historyLoading}
          testsError={Boolean(testsError)}
          inProgressError={Boolean(inProgressError)}
          historyError={Boolean(historyError)}
        />

        {!isInitialDataLoading && !testsError && Boolean(historyError) && (
          <ErrorState
            compact
            title="Couldn't load your attempt history"
            message="Recent scores and completion count may be unavailable."
            onRetry={() => void mutateHistory()}
          />
        )}

        {!inProgressLoading && !testsError && Boolean(inProgressError) && (
          <ErrorState
            compact
            title="Couldn't load active attempts"
            message="In-progress tests may be temporarily unavailable."
            onRetry={() => void mutateInProgress()}
          />
        )}

        <InProgressSection items={inProgress} />

        {!historyError && history.length > 0 && (
          <RecentActivitySection history={history} testsById={testsById} />
        )}

        <section aria-labelledby="recommended-heading" className="space-y-3">
          <div className="flex items-center justify-between gap-3">
            <h2 id="recommended-heading" className="text-lg font-semibold text-foreground transition-colors duration-200">
              Recommended Next Tests
            </h2>
            {!testsError && tests.length > 0 && (
              <Link to="/tests" className="flex shrink-0 items-center gap-1 text-sm font-medium text-primary hover:underline">
                Browse all tests <ArrowRight size={14} aria-hidden="true" />
              </Link>
            )}
          </div>
          <DashboardTests
            tests={tests}
            attemptMap={attemptMap}
            inProgressMap={inProgressMap}
            isInitialDataLoading={isInitialDataLoading}
            testsError={Boolean(testsError)}
            onRetryTests={retryAll}
          />
        </section>
      </div>
    </Layout>
  )
}
