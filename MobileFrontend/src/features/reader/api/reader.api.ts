import { apiClient, type ApiClient } from '@/api/client';
import { endpoints } from '@/api/endpoints';

import type { CatalogueResponse, ContentPagesResponse, ReadingPage } from './reader.types';

/**
 * Typed reader API methods (backend `modules/contents/contents.controller.ts`).
 *
 * Content details (`GET /contents/:id`) are intentionally reused from the
 * content feature (`features/content/contents-api.ts#getContentStatus`) —
 * one typed method per endpoint, no duplication. Every function accepts an
 * injectable client for tests; the default singleton carries the bearer
 * token and single-flight refresh interceptor.
 */

export const CATALOGUE_PAGE_SIZE = 20;
export const CONTENT_PAGES_PAGE_SIZE = 20;

export async function listContents(
  page: number,
  size: number = CATALOGUE_PAGE_SIZE,
  client: ApiClient = apiClient,
): Promise<CatalogueResponse> {
  const response = await client.get<CatalogueResponse>(endpoints.contents, {
    params: { page, size },
  });
  return response.data;
}

export async function listContentPages(
  contentId: string,
  page: number,
  size: number = CONTENT_PAGES_PAGE_SIZE,
  client: ApiClient = apiClient,
): Promise<ContentPagesResponse> {
  const response = await client.get<ContentPagesResponse>(
    `${endpoints.contents}/${encodeURIComponent(contentId)}/pages`,
    { params: { page, size } },
  );
  return response.data;
}

export async function getReadingPage(
  contentId: string,
  pageNumber: number,
  client: ApiClient = apiClient,
): Promise<ReadingPage> {
  const response = await client.get<ReadingPage>(
    `${endpoints.contents}/${encodeURIComponent(contentId)}/pages/${pageNumber}`,
  );
  return response.data;
}
