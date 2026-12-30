import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import Layout from '../components/shared/Layout'
import useSWR from 'swr'
import { fetcher } from '../api/api'
import type { HistoryItem, InProgressAttempt, TestCatalogItem } from '../types/api'
import { SUBJECTS, SERIES_LABELS, TYPE_LABELS } from '../utils/constants'
import { NONE_SUBJECT_PARAM, useTestNavigation } from '../hooks/useTestNavigation'
import type { NavigationStep, NavigationType } from '../hooks/useTestNavigation'
import { BookOpen, ChevronRight, CheckCircle, PlayCircle, Search } from 'lucide-react'
import clsx from 'clsx'
import { TestCardSkeleton } from '../components/shared/Skeletons'
import ErrorState from '../components/shared/ErrorState'
import TestMetaRow from '../components/shared/TestMetaRow'
import { Card, CardContent, CardHeader, CardTitle, CardFooter } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { CustomSelect } from '@/components/ui/select'

type StatusFilter = 'all' | 'not_started' | 'in_progress' | 'completed'
type SortOption = 'newest' | 'title_asc' | 'duration_asc' | 'duration_desc'

const STATUS_FILTER_OPTIONS = [
  { value: 'all', label: 'All statuses' },
  { value: 'not_started', label: 'Not started' },
  { value: 'in_progress', label: 'In progress' },
  { value: 'completed', label: 'Completed' },
]

const SORT_OPTIONS = [
  { value: 'newest', label: 'Newest first' },
  { value: 'title_asc', label: 'Title (A–Z)' },
  { value: 'duration_asc', label: 'Shortest first' },
  { value: 'duration_desc', label: 'Longest first' },
]

function scoreBadgeClass(pct: number): string {
  if (pct >= 75) return 'bg-[var(--success-text)]/10 text-success-text dark:text-success-text'
  if (pct >= 50) return 'bg-[var(--warning-text)]/10 text-warning-text dark:text-warning-text'
  return 'bg-[var(--destructive)]/10 text-destructive dark:text-destructive'
}

export function formatTestGroupLabel(test: TestCatalogItem): string | null {
  if (test.category === 'weekly_quiz') {
    return test.subject ? `Weekly Quiz · ${test.subject}` : 'Weekly Quiz'
  }
  if (test.category === 'test_series') {
    const parts = [
      test.series_name ? SERIES_LABELS[test.series_name] || test.series_name : 'Test Series',
      test.test_type ? TYPE_LABELS[test.test_type] || test.test_type : null,
      test.test_type === 'topic_wise' && test.subject ? test.subject : null,
    ].filter((part): part is string => Boolean(part))
    return parts.join(' · ')
  }
  return test.subject || null
}

function getTestStatus(
  attempt: HistoryItem | undefined,
  inProgress: InProgressAttempt | undefined,
): Exclude<StatusFilter, 'all'> {
  if (inProgress) return 'in_progress'
  if (attempt?.status === 'submitted') return 'completed'
  return 'not_started'
}

function filterAndSortTests(
  tests: TestCatalogItem[],
  history: Record<number, HistoryItem | undefined>,
  inProgressMap: Record<number, InProgressAttempt | undefined>,
  search: string,
  statusFilter: StatusFilter,
  sort: SortOption,
): TestCatalogItem[] {
  const query = search.trim().toLowerCase()
  const filtered = tests.filter(test => {
    const status = getTestStatus(history[test.id], inProgressMap[test.id])
    if (statusFilter !== 'all' && status !== statusFilter) return false
    if (!query) return true
    const groupLabel = formatTestGroupLabel(test)?.toLowerCase() || ''
    return (
      test.title.toLowerCase().includes(query) ||
      (test.subject || '').toLowerCase().includes(query) ||
      groupLabel.includes(query)
    )
  })

  const sorted = [...filtered]
  if (sort === 'title_asc') {
    sorted.sort((a, b) => a.title.localeCompare(b.title))
  } else if (sort === 'duration_asc') {
    sorted.sort((a, b) => a.duration_minutes - b.duration_minutes)
  } else if (sort === 'duration_desc') {
    sorted.sort((a, b) => b.duration_minutes - a.duration_minutes)
  } else {
    sorted.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
  }
  return sorted
}

export interface TestCardFooterProps {
  done: boolean
  attempt: HistoryItem | undefined
  inProgress?: InProgressAttempt
  test: TestCatalogItem
}

function TestCardFooter({ done, attempt, inProgress, test }: TestCardFooterProps) {
  return (
    <CardFooter className="mt-auto border-t-0 bg-transparent p-4 pt-0">
      {inProgress ? (
        <div className="flex gap-2 w-full">
          {done && attempt?.id != null && (
            <Button asChild variant="outline" className="flex-1 h-9 text-xs border-border">
              <Link to={`/results/${attempt.id}`}>View Result</Link>
            </Button>
          )}
          <Button asChild className={done && attempt?.id != null ? 'flex-1 h-9 text-xs gap-1.5' : 'w-full h-9 text-xs gap-1.5'}>
            <Link to={`/tests/${test.id}`}>
              <PlayCircle size={13} aria-hidden="true" /> Resume
            </Link>
          </Button>
        </div>
      ) : done ? (
        <div className="flex gap-2 w-full">
          {attempt?.id != null && (
            <Button asChild variant="outline" className="flex-1 h-9 text-xs border-primary/30 text-primary hover:bg-primary/10">
              <Link to={`/results/${attempt.id}`}>
                View Result
              </Link>
            </Button>
          )}
          <Button asChild variant={attempt?.id != null ? 'secondary' : 'outline'} className={`${attempt?.id != null ? 'flex-1' : 'w-full'} h-9 text-xs`}>
            <Link to={`/tests/${test.id}`}>
              Retake
            </Link>
          </Button>
        </div>
      ) : (
        <Button asChild variant="outline" className="w-full h-9 text-xs border-border hover:border-primary/50 hover:text-primary">
          <Link to={`/tests/${test.id}`}>
            View Instructions
          </Link>
        </Button>
      )}
    </CardFooter>
  )
}

export interface TestCardProps {
  test: TestCatalogItem
  attempt: HistoryItem | undefined
  inProgress?: InProgressAttempt
  showGroupLabel?: boolean
}

function TestCard({ test, attempt, inProgress, showGroupLabel = false }: TestCardProps) {
  const done = attempt?.status === 'submitted'
  const pct = done && attempt?.total_marks
    // @ts-expect-error TODO(null-safety): score may be null before submit; Math.round(null / total_marks * 100) is 0.
    ? Math.round(attempt.score / attempt.total_marks * 100) : null
  const groupLabel = showGroupLabel ? formatTestGroupLabel(test) : null

  return (
    <Card className="h-full flex flex-col hover:border-primary/50 border-border">
      <CardHeader className="p-4 pb-2">
        <div className="flex items-start justify-between gap-2">
          <CardTitle className="font-medium text-sm leading-snug">{test.title}</CardTitle>
          {inProgress ? (
            <Badge variant="outline" className="shrink-0 border-primary/30 bg-primary/10 text-primary text-[10px]">
              In progress
            </Badge>
          ) : done ? (
            <CheckCircle size={15} className="text-success-text flex-shrink-0 mt-0.5" aria-label="Completed" />
          ) : null}
        </div>
        {groupLabel && (
          <p className="text-xs text-muted-foreground mt-1">{groupLabel}</p>
        )}
      </CardHeader>
      <CardContent className="p-4 pt-0 flex-1 flex flex-col gap-3">
        <div className="mt-auto flex flex-col gap-3">
          <TestMetaRow
            durationMinutes={test.duration_minutes}
            questionCount={test.question_count}
            totalMarks={test.total_marks}
          />
          {inProgress && (
            <div className="text-xs px-2.5 py-1.5 rounded border border-primary/25 bg-primary/10 text-primary">
              {inProgress.is_practice
                ? 'Practice attempt · browser-only'
                : `${inProgress.answered_count} / ${inProgress.question_count} answered`}
            </div>
          )}
          {!inProgress && pct !== null && (
            <div className={clsx('text-xs px-2.5 py-1.5 rounded', scoreBadgeClass(pct))}>
              Score: {
                // @ts-expect-error TODO(null-safety): pct implies a present attempt; without one, score access would throw.
                attempt.score?.toFixed(1)
              }/{
                // @ts-expect-error TODO(null-safety): pct implies a present attempt with truthy total_marks; otherwise access would throw.
                attempt.total_marks
              } ({pct}%)
            </div>
          )}
        </div>
      </CardContent>
      <TestCardFooter done={done} attempt={attempt} inProgress={inProgress} test={test} />
    </Card>
  )
}

interface TestDiscoveryToolbarProps {
  search: string
  setSearch: (val: string) => void
  statusFilter: StatusFilter
  setStatusFilter: (val: StatusFilter) => void
  sort: SortOption
  setSort: (val: SortOption) => void
}

function TestDiscoveryToolbar({
  search,
  setSearch,
  statusFilter,
  setStatusFilter,
  sort,
  setSort,
}: TestDiscoveryToolbarProps) {
  return (
    <div className="flex flex-col sm:flex-row gap-2.5">
      <div className="relative flex-1">
        <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <Input
          id="tests-search"
          name="testsSearch"
          value={search}
          onChange={e => setSearch(e.target.value)}
          placeholder="Search tests by title, subject, or series..."
          aria-label="Search tests"
          className="h-9 pl-9 bg-card text-sm"
        />
      </div>
      <div className="flex gap-2">
        <CustomSelect
          id="tests-status-filter"
          name="testsStatusFilter"
          value={statusFilter}
          onChange={val => {
            if (val === 'all' || val === 'not_started' || val === 'in_progress' || val === 'completed') {
              setStatusFilter(val)
            }
          }}
          options={STATUS_FILTER_OPTIONS}
          triggerClassName="h-9 w-36 bg-card"
        />
        <CustomSelect
          id="tests-sort"
          name="testsSort"
          value={sort}
          onChange={val => {
            if (val === 'newest' || val === 'title_asc' || val === 'duration_asc' || val === 'duration_desc') {
              setSort(val)
            }
          }}
          options={SORT_OPTIONS}
          triggerClassName="h-9 w-40 bg-card"
        />
      </div>
    </div>
  )
}

// ── Breadcrumb ────────────────────────────────────────────────────
export interface BreadcrumbProps {
  steps: string[]
  onBack: (index: number) => void
}

function Breadcrumb({ steps, onBack }: BreadcrumbProps) {
  return (
    <nav aria-label="Breadcrumb" className="flex items-center flex-wrap gap-2 text-sm mb-2">
      {steps.map((s, i) => (
        <div key={i} className="flex items-center gap-2">
          {i < steps.length - 1 ? (
            <button type="button" onClick={() => onBack(i)} className="text-primary hover:underline transition-colors duration-200">{s}</button>
          ) : (
            <span className="font-semibold text-foreground transition-colors duration-200">{s}</span>
          )}
          {i < steps.length - 1 && <ChevronRight size={14} className="text-muted-foreground" aria-hidden="true" />}
        </div>
      ))}
    </nav>
  )
}

function SectionHeading({ breadcrumbs, onBack }: { breadcrumbs: string[]; onBack: (index: number) => void }) {
  const currentTitle = breadcrumbs[breadcrumbs.length - 1] ?? 'Tests'
  return (
    <div className="mb-6">
      <Breadcrumb steps={breadcrumbs} onBack={onBack} />
      <h1 className="text-2xl font-bold text-foreground transition-colors duration-200">{currentTitle}</h1>
    </div>
  )
}

// ── Nav Card ──────────────────────────────────────────────────────
export interface NavCardProps {
  label: string
  count?: number
  onClick: () => void
}

function NavCard({ label, count, onClick }: NavCardProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="text-left rounded-xl border border-border bg-card hover:border-primary/50 group w-full transition-colors p-4 sm:p-5 flex items-center justify-between gap-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <div>
        <p className="font-semibold text-card-foreground transition-colors duration-200">{label}</p>
        {count !== undefined && (
          <p className="text-xs mt-1 text-muted-foreground transition-colors duration-200">{count} test{count !== 1 ? 's' : ''}</p>
        )}
      </div>
      <ChevronRight size={18} className="text-primary group-hover:translate-x-1 transition-transform flex-shrink-0" aria-hidden="true" />
    </button>
  )
}

// ── View components (one per nav level) ──────────────────────────

export interface CategoryPickerProps {
  tests: TestCatalogItem[]
  history: Record<number, HistoryItem | undefined>
  inProgressMap: Record<number, InProgressAttempt | undefined>
  push: (type: NavigationType, value: string) => void
  search: string
  setSearch: (val: string) => void
  statusFilter: StatusFilter
  setStatusFilter: (val: StatusFilter) => void
  sort: SortOption
  setSort: (val: SortOption) => void
  historyError?: boolean
  onRetryHistory?: () => void
}

function CategoryPicker({
  tests,
  history,
  inProgressMap,
  push,
  search,
  setSearch,
  statusFilter,
  setStatusFilter,
  sort,
  setSort,
  historyError = false,
  onRetryHistory,
}: CategoryPickerProps) {
  const wqCount = tests.filter(t => t.category === 'weekly_quiz').length
  const tsCount = tests.filter(t => t.category === 'test_series').length
  const discoveredTests = useMemo(
    () => filterAndSortTests(tests, history, inProgressMap, search, statusFilter, sort),
    [tests, history, inProgressMap, search, statusFilter, sort],
  )
  const isFiltering = search.trim().length > 0 || statusFilter !== 'all'

  return (
    <Layout>
      <div className="max-w-5xl mx-auto space-y-6 animate-fade-in">
        <div>
          <h1 className="text-2xl font-bold text-foreground transition-colors duration-200">Tests</h1>
          <p className="text-sm text-muted-foreground mt-1">
            Search across all tests or browse by category. Opening a test shows instructions before the timer starts.
          </p>
        </div>

        <TestDiscoveryToolbar
          search={search}
          setSearch={setSearch}
          statusFilter={statusFilter}
          setStatusFilter={setStatusFilter}
          sort={sort}
          setSort={setSort}
        />

        {historyError && (
          <ErrorState
            compact
            title="Couldn't load your attempt history"
            message="Completion status and scores may be unavailable."
            onRetry={onRetryHistory}
          />
        )}

        {!isFiltering && (
          <div className="grid sm:grid-cols-2 gap-3">
            <NavCard label="Weekly Quiz" count={wqCount} onClick={() => push('category', 'weekly_quiz')} />
            <NavCard label="Test Series" count={tsCount} onClick={() => push('category', 'test_series')} />
          </div>
        )}

        <section className="space-y-3" aria-label={isFiltering ? 'Filtered tests' : 'All tests'}>
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-foreground">
              {isFiltering ? `Matching Tests (${discoveredTests.length})` : `All Tests (${discoveredTests.length})`}
            </h2>
            {isFiltering && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  setSearch('')
                  setStatusFilter('all')
                }}
              >
                Clear filters
              </Button>
            )}
          </div>

          {discoveredTests.length === 0 ? (
            <Card className="border-border">
              <CardContent className="p-10 text-center flex flex-col items-center">
                <BookOpen size={34} className="text-muted-foreground mb-3" aria-hidden="true" />
                <p className="text-muted-foreground">
                  {tests.length === 0 ? 'No tests here yet. Check back later.' : 'No tests match your current filters.'}
                </p>
              </CardContent>
            </Card>
          ) : (
            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {discoveredTests.map(test => (
                <TestCard
                  key={test.id}
                  test={test}
                  attempt={history[test.id]}
                  inProgress={inProgressMap[test.id]}
                  showGroupLabel
                />
              ))}
            </div>
          )}
        </section>
      </div>
    </Layout>
  )
}

export interface WeeklyQuizSubjectsProps {
  tests: TestCatalogItem[]
  push: (type: NavigationType, value: string) => void
  breadcrumbs: string[]
  goBack: (index: number) => void
}

function WeeklyQuizSubjects({ tests, push, breadcrumbs, goBack }: WeeklyQuizSubjectsProps) {
  return (
    <Layout>
      <div className="max-w-4xl mx-auto animate-fade-in">
        <SectionHeading breadcrumbs={breadcrumbs} onBack={goBack} />
        <div className="grid sm:grid-cols-2 gap-3">
          {SUBJECTS.map(sub => {
            const count = tests.filter(t => t.category === 'weekly_quiz' && t.subject === sub).length
            if (count === 0) return null
            return <NavCard key={sub} label={sub} count={count} onClick={() => push('subject', sub)} />
          })}
          {tests.filter(t => t.category === 'weekly_quiz' && !t.subject).length > 0 && (
            <NavCard label="General"
              count={tests.filter(t => t.category === 'weekly_quiz' && !t.subject).length}
              onClick={() => push('subject', NONE_SUBJECT_PARAM)} />
          )}
        </div>
      </div>
    </Layout>
  )
}

// ── Generic Option Picker ─────────────────────────────────────────

export interface OptionPickerProps<TItem extends { value: string }> {
  items: TItem[]
  getLabel: (item: TItem) => string
  getCount: (item: TItem) => number
  onSelect: (value: string) => void
  breadcrumbs: string[]
  goBack: (index: number) => void
  gapClassName?: string
}

function OptionPicker<TItem extends { value: string }>({ items, getLabel, getCount, onSelect, breadcrumbs, goBack, gapClassName = 'gap-4' }: OptionPickerProps<TItem>) {
  return (
    <Layout>
      <div className="max-w-4xl mx-auto animate-fade-in">
        <SectionHeading breadcrumbs={breadcrumbs} onBack={goBack} />
        <div className={`grid sm:grid-cols-2 ${gapClassName}`}>
          {items.map(item => {
            const count = getCount(item)
            if (count === 0) return null
            return <NavCard key={item.value} label={getLabel(item)} count={count} onClick={() => onSelect(item.value)} />
          })}
        </div>
      </div>
    </Layout>
  )
}

export interface TestSeriesPickerProps {
  tests: TestCatalogItem[]
  push: (type: NavigationType, value: string) => void
  breadcrumbs: string[]
  goBack: (index: number) => void
}

function TestSeriesPicker({ tests, push, breadcrumbs, goBack }: TestSeriesPickerProps) {
  const items = (['made_easy', 'go_classes'] as const).map(value => ({ value }))
  return <OptionPicker items={items} getLabel={i => SERIES_LABELS[i.value]}
    getCount={i => tests.filter(t => t.category === 'test_series' && t.series_name === i.value).length}
    onSelect={val => push('series', val)} breadcrumbs={breadcrumbs} goBack={goBack} />
}

export interface TestTypePickerProps {
  tests: TestCatalogItem[]
  nav: NavigationStep[]
  push: (type: NavigationType, value: string) => void
  breadcrumbs: string[]
  goBack: (index: number) => void
}

function TestTypePicker({ tests, nav, push, breadcrumbs, goBack }: TestTypePickerProps) {
  const items = (['subject_wise', 'topic_wise', 'full_length'] as const).map(value => ({ value }))
  return <OptionPicker items={items} getLabel={i => TYPE_LABELS[i.value]}
    getCount={i => tests.filter(t => t.category === 'test_series' && t.series_name === nav[1]?.value && t.test_type === i.value).length}
    onSelect={val => push('type', val)} breadcrumbs={breadcrumbs} goBack={goBack} />
}

export interface TopicWiseSubjectsProps {
  filteredTests: TestCatalogItem[]
  push: (type: NavigationType, value: string) => void
  breadcrumbs: string[]
  goBack: (index: number) => void
}

function TopicWiseSubjects({ filteredTests, push, breadcrumbs, goBack }: TopicWiseSubjectsProps) {
  const items = SUBJECTS.map(value => ({ value }))
  return <OptionPicker items={items} getLabel={i => i.value} gapClassName="gap-3"
    getCount={i => filteredTests.filter(t => t.subject === i.value).length}
    onSelect={val => push('subject', val)} breadcrumbs={breadcrumbs} goBack={goBack} />
}

export interface TestListProps {
  filteredTests: TestCatalogItem[]
  history: Record<number, HistoryItem | undefined>
  inProgressMap: Record<number, InProgressAttempt | undefined>
  breadcrumbs: string[]
  goBack: (index: number) => void
  search: string
  setSearch: (val: string) => void
  statusFilter: StatusFilter
  setStatusFilter: (val: StatusFilter) => void
  sort: SortOption
  setSort: (val: SortOption) => void
  historyError?: boolean
  onRetryHistory?: () => void
}

function TestList({
  filteredTests,
  history,
  inProgressMap,
  breadcrumbs,
  goBack,
  search,
  setSearch,
  statusFilter,
  setStatusFilter,
  sort,
  setSort,
  historyError = false,
  onRetryHistory,
}: TestListProps) {
  const visibleTests = useMemo(
    () => filterAndSortTests(filteredTests, history, inProgressMap, search, statusFilter, sort),
    [filteredTests, history, inProgressMap, search, statusFilter, sort],
  )

  return (
    <Layout>
      <div className="max-w-5xl mx-auto space-y-5 animate-fade-in">
        <SectionHeading breadcrumbs={breadcrumbs} onBack={goBack} />
        <TestDiscoveryToolbar
          search={search}
          setSearch={setSearch}
          statusFilter={statusFilter}
          setStatusFilter={setStatusFilter}
          sort={sort}
          setSort={setSort}
        />
        {historyError && (
          <ErrorState
            compact
            title="Couldn't load your attempt history"
            message="Completion status and scores may be unavailable."
            onRetry={onRetryHistory}
          />
        )}
        {visibleTests.length === 0 ? (
          <Card className="border-border">
            <CardContent className="p-12 text-center flex flex-col items-center">
              <BookOpen size={36} className="text-muted-foreground mb-3" aria-hidden="true" />
              <p className="text-muted-foreground">
                {filteredTests.length === 0 ? 'No tests here yet. Check back later.' : 'No tests match your current filters.'}
              </p>
            </CardContent>
          </Card>
        ) : (
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {visibleTests.map(t => (
              <TestCard
                key={t.id}
                test={t}
                attempt={history[t.id]}
                inProgress={inProgressMap[t.id]}
                showGroupLabel
              />
            ))}
          </div>
        )}
      </div>
    </Layout>
  )
}

// ── View resolver: table-driven dispatch ─────────────────────────

const isRoot = (nav: NavigationStep[]): boolean => nav.length === 0
const isWeeklyQuizCategory = (nav: NavigationStep[]): boolean => nav.length === 1 && nav[0].value === 'weekly_quiz'
const isTestSeriesCategory = (nav: NavigationStep[]): boolean => nav.length === 1 && nav[0].value === 'test_series'
const isTestSeriesTypeLevel = (nav: NavigationStep[]): boolean => nav.length === 2 && nav[0].value === 'test_series'
const isTopicWiseLevel = (currentNav: NavigationStep | undefined): boolean => currentNav?.type === 'type' && currentNav?.value === 'topic_wise'

export interface ResolveViewProps {
  nav: NavigationStep[]
  currentNav: NavigationStep | undefined
  tests: TestCatalogItem[]
  filteredTests: TestCatalogItem[]
  history: Record<number, HistoryItem | undefined>
  inProgressMap: Record<number, InProgressAttempt | undefined>
  push: (type: NavigationType, value: string) => void
  goBack: (index: number) => void
  breadcrumbs: string[]
  search: string
  setSearch: (val: string) => void
  statusFilter: StatusFilter
  setStatusFilter: (val: StatusFilter) => void
  sort: SortOption
  setSort: (val: SortOption) => void
  historyError?: boolean
  onRetryHistory?: () => void
}

type ViewComponent = typeof CategoryPicker | typeof WeeklyQuizSubjects | typeof TestSeriesPicker | typeof TestTypePicker | typeof TopicWiseSubjects | typeof TestList

interface ViewRoute {
  test: (props: ResolveViewProps) => boolean
  Component: ViewComponent
}

const ROUTES: ViewRoute[] = [
  { test: ({ nav }) => isRoot(nav), Component: CategoryPicker },
  { test: ({ nav }) => isWeeklyQuizCategory(nav), Component: WeeklyQuizSubjects },
  { test: ({ nav }) => isTestSeriesCategory(nav), Component: TestSeriesPicker },
  { test: ({ nav }) => isTestSeriesTypeLevel(nav), Component: TestTypePicker },
  { test: ({ currentNav }) => isTopicWiseLevel(currentNav), Component: TopicWiseSubjects },
]

function resolveView(props: ResolveViewProps) {
  const route = ROUTES.find(r => r.test(props))
  const Component = route ? route.Component : TestList
  return <Component {...props} />
}

export default function TestsPage() {
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  const [sort, setSort] = useState<SortOption>('newest')

  const {
    data: testsData,
    isLoading: testsLoading,
    error: testsError,
    mutate: mutateTests,
  } = useSWR<TestCatalogItem[]>('/tests', fetcher)
  const {
    data: historyData,
    isLoading: historyLoading,
    error: historyError,
    mutate: mutateHistory,
  } = useSWR<HistoryItem[]>('/tests/my/history', fetcher)
  const { data: inProgressData } = useSWR<InProgressAttempt[]>('/tests/my/in-progress', fetcher)

  const loading = testsLoading || historyLoading
  const tests = testsData || []

  const history = useMemo<Record<number, HistoryItem | undefined>>(() => {
    if (!historyData) return {}
    const map: Record<number, HistoryItem | undefined> = {}
    historyData.forEach(a => { if (!map[a.test_id] || a.status === 'submitted') map[a.test_id] = a })
    return map
  }, [historyData])

  const inProgressMap = useMemo<Record<number, InProgressAttempt | undefined>>(() => {
    if (!Array.isArray(inProgressData)) return {}
    const map: Record<number, InProgressAttempt | undefined> = {}
    inProgressData.forEach(a => { if (!map[a.test_id]) map[a.test_id] = a })
    return map
  }, [inProgressData])

  const { nav, currentNav, push, goBack, filteredTests, breadcrumbs } = useTestNavigation(tests)

  if (loading) {
    return (
      <Layout>
        <div className="max-w-5xl mx-auto animate-fade-in">
          {nav.length === 0 ? (
            <h1 className="text-2xl font-bold mb-6 text-foreground transition-colors duration-200">Tests</h1>
          ) : (
            <SectionHeading breadcrumbs={breadcrumbs} onBack={goBack} />
          )}
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <TestCardSkeleton /><TestCardSkeleton /><TestCardSkeleton /><TestCardSkeleton />
          </div>
        </div>
      </Layout>
    )
  }

  if (testsError) {
    return (
      <Layout>
        <div className="max-w-4xl mx-auto space-y-6 animate-fade-in">
          {nav.length === 0 ? (
            <h1 className="text-2xl font-bold text-foreground transition-colors duration-200">Tests</h1>
          ) : (
            <SectionHeading breadcrumbs={breadcrumbs} onBack={goBack} />
          )}
          <ErrorState
            title="Couldn't load tests"
            message="Please check your connection and try again."
            onRetry={() => {
              void mutateTests()
              if (historyError) void mutateHistory()
            }}
          />
        </div>
      </Layout>
    )
  }

  return resolveView({
    nav,
    currentNav,
    tests,
    filteredTests,
    history,
    inProgressMap,
    push,
    goBack,
    breadcrumbs,
    search,
    setSearch,
    statusFilter,
    setStatusFilter,
    sort,
    setSort,
    historyError: Boolean(historyError),
    onRetryHistory: () => void mutateHistory(),
  })
}
