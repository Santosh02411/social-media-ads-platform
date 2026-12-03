'use client'

import { useRef, useState } from 'react'
import {
  ArrowTopRightOnSquareIcon,
  ArrowUpTrayIcon,
  PhotoIcon,
  PlusIcon,
  TrashIcon,
} from '@heroicons/react/24/outline'
import DashboardLayout from '@/components/DashboardLayout'
import { useConfirm } from '@/components/ConfirmProvider'
import { EmptyState, ErrorState, SkeletonList } from '@/components/states'
import { useDeleteMedia, useMediaLibrary, useUploadMedia } from '@/lib/hooks'
import { API_URL, formatBytes } from '@/lib/format'
import type { Media } from '@/types'

function Preview({ item }: { item: Media }) {
  const src = `${API_URL}${item.url}`
  if (item.mime_type.startsWith('video/'))
    return <video src={src} className="h-48 w-full object-cover" controls preload="metadata" />
  if (item.mime_type.startsWith('image/'))
    return <img src={src} alt={item.original_name} className="h-48 w-full object-cover" />
  return (
    <div className="flex h-48 w-full items-center justify-center text-sm text-gray-500">{item.mime_type}</div>
  )
}

export default function MediaPage() {
  const confirm = useConfirm()
  const library = useMediaLibrary()
  const upload = useUploadMedia()
  const remove = useDeleteMedia()
  const [selectedFile, setSelectedFile] = useState<File | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const items = library.data?.pages.flatMap((page) => page.media) ?? []
  const total = library.data?.pages[0]?.pagination.total ?? 0

  const handleUpload = () => {
    if (!selectedFile) return
    upload.mutate(selectedFile, {
      onSuccess: () => {
        setSelectedFile(null)
        if (inputRef.current) inputRef.current.value = ''
      },
    })
  }

  async function handleDelete(item: Media) {
    const ok = await confirm({
      title: `Delete "${item.original_name}"?`,
      description: 'The file is removed from storage. Campaigns that use it will no longer have it attached.',
      confirmLabel: 'Delete',
      danger: true,
    })
    if (ok) remove.mutate(item.id)
  }

  return (
    <DashboardLayout>
      <div className="px-4 py-8 sm:px-6 lg:px-8">
        <div className="mb-8">
          <h1 className="text-3xl font-bold text-gray-900">Media Library</h1>
          <p className="mt-2 text-gray-600">
            Manage your images, videos, and other media assets for campaigns.
          </p>
        </div>

        <div className="mb-8 rounded-lg bg-white p-6 shadow">
          <h2 className="mb-4 text-lg font-semibold text-gray-900">Upload Media</h2>
          <div className="rounded-lg border-2 border-dashed border-gray-300 p-6 text-center">
            <ArrowUpTrayIcon className="mx-auto mb-4 h-12 w-12 text-gray-500" aria-hidden="true" />
            <div className="space-y-4">
              <div>
                {/* Disabled while uploading: picking another file mid-upload used to get the selection wiped */}
                <label
                  htmlFor="file-upload"
                  className={upload.isPending ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'}
                >
                  <span className="btn-primary inline-flex items-center">
                    <PlusIcon className="mr-2 h-5 w-5" aria-hidden="true" />
                    Select File
                  </span>
                  <input
                    id="file-upload"
                    ref={inputRef}
                    type="file"
                    className="hidden"
                    accept="image/*,video/*"
                    disabled={upload.isPending}
                    onChange={(e) => setSelectedFile(e.target.files?.[0] ?? null)}
                  />
                </label>
              </div>

              {selectedFile && (
                <div className="rounded-lg bg-gray-50 p-4">
                  <p className="text-sm text-gray-600">
                    Selected: <span className="font-medium">{selectedFile.name}</span>
                  </p>
                  <p className="text-xs text-gray-500">Size: {formatBytes(selectedFile.size)}</p>
                </div>
              )}

              <button
                onClick={handleUpload}
                disabled={!selectedFile || upload.isPending}
                className="btn-primary disabled:cursor-not-allowed disabled:opacity-50"
              >
                {upload.isPending ? 'Uploading...' : 'Upload Media'}
              </button>
            </div>
          </div>
        </div>

        <div className="rounded-lg bg-white p-6 shadow">
          <h2 className="mb-4 text-lg font-semibold text-gray-900">Media Files</h2>

          {library.isLoading ? (
            <SkeletonList rows={2} height="h-48" />
          ) : library.isError ? (
            <ErrorState message="Could not load your media." onRetry={() => library.refetch()} />
          ) : items.length === 0 ? (
            <EmptyState
              icon={PhotoIcon}
              title="No media files yet"
              description="Upload an image or a video to use it in your campaigns."
            />
          ) : (
            <div className="grid grid-cols-1 gap-6 md:grid-cols-2 lg:grid-cols-4">
              {items.map((item) => (
                <div key={item.id} className="overflow-hidden rounded-lg border">
                  <Preview item={item} />
                  <div className="p-4">
                    <h3 className="truncate font-medium text-gray-900">{item.original_name}</h3>
                    <p className="text-sm text-gray-500">{formatBytes(item.size)}</p>
                    <div className="mt-4 flex items-center justify-between">
                      <a
                        href={`${API_URL}${item.url}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="p-2 text-gray-600 hover:text-gray-900"
                        title="Open in a new tab"
                        aria-label={`Open ${item.original_name} in a new tab`}
                      >
                        <ArrowTopRightOnSquareIcon className="h-5 w-5" aria-hidden="true" />
                      </a>
                      <button
                        onClick={() => handleDelete(item)}
                        className="p-2 text-red-600 hover:text-red-800"
                        title="Delete"
                        aria-label={`Delete ${item.original_name}`}
                      >
                        <TrashIcon className="h-5 w-5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                </div>
              ))}
              {library.hasNextPage && (
                <div className="col-span-full flex justify-center pt-2">
                  <button
                    className="btn-outline"
                    disabled={library.isFetchingNextPage}
                    onClick={() => library.fetchNextPage()}
                  >
                    {library.isFetchingNextPage ? 'Loading…' : `Load more (${items.length} of ${total})`}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </DashboardLayout>
  )
}
