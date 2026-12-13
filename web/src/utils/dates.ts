export function todayIsoDate(now = new Date()) {
  const year = now.getFullYear()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

export function isFutureIsoDate(value: string, today = todayIsoDate()) {
  return value !== '' && value > today
}

export function formatDate(value: string) {
  const date = new Date(value.length === 10 ? `${value}T00:00:00Z` : value)
  return new Intl.DateTimeFormat('en', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(date)
}
