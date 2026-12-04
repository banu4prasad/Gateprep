import { Component } from 'react'
import type { ErrorInfo, ReactNode } from 'react'
import ErrorFallback from './ErrorFallback'
import { captureRenderError } from '@/lib/sentry'

interface Props {
  children: ReactNode
}

interface State {
  failed: boolean
}

/** Top-level boundary: shows `ErrorFallback` instead of a blank screen and reports the crash. */
export default class AppErrorBoundary extends Component<Props, State> {
  state: State = { failed: false }

  static getDerivedStateFromError(): State {
    return { failed: true }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    captureRenderError(error, info.componentStack)
  }

  render(): ReactNode {
    return this.state.failed ? <ErrorFallback /> : this.props.children
  }
}
