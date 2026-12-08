import { Suspense } from 'react'
import { Settings } from '@/views/Settings'

export default function Page() {
  return (
    <Suspense>
      <Settings />
    </Suspense>
  )
}
