export const MAX_BCRYPT_BYTES = 72

export interface PasswordRuleResult {
  id: 'length' | 'bytes' | 'pattern' | 'email'
  label: string
  passed: boolean
}

export interface PasswordEvaluation {
  rules: PasswordRuleResult[]
  score: number
  label: 'Too weak' | 'Fair' | 'Good' | 'Strong'
  allPassed: boolean
  utf8Bytes: number
}

const utf8Encoder = new TextEncoder()

export function getUtf8ByteLength(value: string): number {
  return utf8Encoder.encode(value).length
}

/** Client-side feedback aligned with backend `validate_password_strength` (excluding server common-password denylist). */
export function evaluatePassword(password: string, email?: string): PasswordEvaluation {
  const utf8Bytes = getUtf8ByteLength(password)
  const lowered = password.trim().toLowerCase()
  const localPart = email ? email.trim().toLowerCase().split('@', 1)[0] ?? '' : ''

  const hasMinLength = password.length >= 8
  const withinByteLimit = utf8Bytes <= MAX_BCRYPT_BYTES
  const notPredictable =
    lowered.length === 0
      ? false
      : new Set(lowered).size > 2 &&
        !'01234567890'.includes(lowered) &&
        !'abcdefghijklmnopqrstuvwxyz'.includes(lowered)
  const noEmailLocal = localPart.length < 4 || lowered.length === 0 || !lowered.includes(localPart)

  const rules: PasswordRuleResult[] = [
    { id: 'length', label: 'At least 8 characters', passed: hasMinLength },
    { id: 'bytes', label: `At most ${MAX_BCRYPT_BYTES} UTF-8 bytes`, passed: password.length > 0 && withinByteLimit },
    { id: 'pattern', label: 'Not repeated or sequential characters', passed: notPredictable },
  ]

  if (localPart.length >= 4) {
    rules.push({
      id: 'email',
      label: 'Does not contain your email name',
      passed: password.length > 0 && noEmailLocal,
    })
  }

  const allPassed =
    hasMinLength &&
    withinByteLimit &&
    notPredictable &&
    noEmailLocal

  let diversity = 0
  if (/[a-z]/.test(password)) diversity += 1
  if (/[A-Z]/.test(password)) diversity += 1
  if (/\d/.test(password)) diversity += 1
  if (/[^A-Za-z0-9]/.test(password)) diversity += 1

  let score = 0
  if (password.length > 0 && allPassed) {
    score = 2
    if (password.length >= 12 && diversity >= 2) score = 3
    if (password.length >= 12 && diversity >= 3) score = 4
  } else if (hasMinLength && withinByteLimit) {
    score = 1
  }

  const label = score >= 4 ? 'Strong' : score === 3 ? 'Good' : score === 2 ? 'Fair' : 'Too weak'
  return { rules, score, label, allPassed, utf8Bytes }
}
