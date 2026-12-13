'use client'

import Link from 'next/link'
import { useParams, useRouter } from 'next/navigation'
import { ArrowLeftIcon } from '@heroicons/react/24/outline'
import CampaignForm from '@/components/CampaignForm'
import DashboardLayout from '@/components/DashboardLayout'
import { ErrorState, SkeletonList } from '@/components/states'
import { useCampaign, useUpdateCampaign } from '@/lib/hooks'

export default function EditCampaignPage() {
  const { id } = useParams<{ id: string }>()
  const router = useRouter()
  const detail = useCampaign(id)
  const update = useUpdateCampaign()

  const campaign = detail.data?.campaign
  const live = (campaign?.platforms ?? []).some((p) => p.status === 'success')

  return (
    <DashboardLayout>
      <div className="max-w-4xl px-4 py-8 sm:px-6 lg:px-8">
        <Link
          href={`/campaigns/${id}`}
          className="mb-4 inline-flex items-center text-sm text-gray-600 hover:text-gray-900"
        >
          <ArrowLeftIcon className="mr-1 h-4 w-4" aria-hidden="true" /> Back to the campaign
        </Link>
        <h1 className="mb-6 text-3xl font-bold text-gray-900">Edit campaign</h1>

        {detail.isLoading ? (
          <SkeletonList rows={3} height="h-40" />
        ) : detail.isError || !detail.data || !campaign ? (
          <ErrorState message="This campaign could not be loaded." onRetry={() => detail.refetch()} />
        ) : campaign.status === 'publishing' ? (
          <div role="alert" className="rounded-md bg-blue-50 p-4 text-sm text-blue-900">
            This campaign is being published right now. Try again in a moment.
          </div>
        ) : (
          <>
            {live && (
              <div
                role="note"
                className="mb-6 rounded-md border border-yellow-200 bg-yellow-50 p-4 text-sm text-yellow-900"
              >
                <strong>Ads from this campaign already exist on the platforms.</strong> Changes are saved
                here, but the live ads are not modified. To change what is running, edit the ads in the
                platform itself or publish a copy of this campaign.
              </div>
            )}
            <CampaignForm
              key={campaign.id}
              mode="edit"
              initial={{ campaign, mediaIds: detail.data.media.map((m) => m.id) }}
              submitting={update.isPending}
              onSubmit={(data) =>
                update.mutate({ id, data }, { onSuccess: () => router.push(`/campaigns/${id}`) })
              }
            />
          </>
        )}
      </div>
    </DashboardLayout>
  )
}
