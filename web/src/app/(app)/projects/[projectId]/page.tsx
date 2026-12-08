import { Suspense } from 'react'
import { ProjectDetail } from '@/views/ProjectDetail'

export default function Page() {
  return (
    <Suspense>
      <ProjectDetail />
    </Suspense>
  )
}
