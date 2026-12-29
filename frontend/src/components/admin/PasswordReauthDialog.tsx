import { useEffect, useState } from 'react'
import type { FormEvent, ReactElement } from 'react'
import { KeyRound } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import Spinner from '@/components/shared/Spinner'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

export interface PasswordReauthDialogProps {
  open: boolean
  loading: boolean
  targetLabel?: string
  onCancel: () => void
  onConfirm: (adminPassword: string) => Promise<void>
}

export default function PasswordReauthDialog({
  open,
  loading,
  targetLabel,
  onCancel,
  onConfirm,
}: PasswordReauthDialogProps): ReactElement {
  const [password, setPassword] = useState('')

  useEffect(() => {
    if (!open) setPassword('')
  }, [open])

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (!password || loading) return
    const submitted = password
    setPassword('')
    await onConfirm(submitted)
  }

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => { if (!nextOpen && !loading) onCancel() }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Confirm admin password</DialogTitle>
          <DialogDescription>
            {targetLabel
              ? `Re-enter your password to generate a reset link for ${targetLabel}.`
              : 'Re-enter your password to generate a password reset link.'}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <Label htmlFor="admin-reauth-password">Admin password</Label>
            <Input
              id="admin-reauth-password"
              type="password"
              autoComplete="current-password"
              required
              autoFocus
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder="Enter your password"
            />
          </div>

          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="ghost" disabled={loading} onClick={onCancel}>
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" disabled={!password || loading} className="gap-1.5">
              {loading ? <Spinner size={14} /> : <KeyRound size={14} aria-hidden="true" />}
              {loading ? 'Verifying...' : 'Generate Reset Link'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
