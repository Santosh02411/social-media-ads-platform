'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { ArrowLeftIcon } from '@heroicons/react/24/outline'
import CampaignForm from '@/components/CampaignForm'
import DashboardLayout from '@/components/DashboardLayout'
import { useCreateCampaign } from '@/lib/hooks'
import type { CreateCampaignData } from '@/types'

export default function NewCampaignPage() {
  const router = useRouter()
  const createCampaign = useCreateCampaign()

  return (
    <DashboardLayout>
      <div className="px-4 sm:px-6 lg:px-8 py-8 max-w-4xl">
        <Link
          href="/campaigns"
          className="inline-flex items-center text-sm text-gray-600 hover:text-gray-900 mb-4"
        >
          <ArrowLeftIcon className="h-4 w-4 mr-1" aria-hidden="true" /> Back to campaigns
        </Link>
        <h1 className="text-3xl font-bold text-gray-900 mb-8">New campaign</h1>
        <CampaignForm
          mode="create"
          submitting={createCampaign.isPending}
          onSubmit={(data, { publish }) =>
            createCampaign.mutate(
              { data: data as CreateCampaignData, publish },
              { onSuccess: () => router.push('/campaigns') },
            )
          }
        />
      </div>
    </DashboardLayout>
  )
}
