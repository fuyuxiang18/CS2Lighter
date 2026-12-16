import type { WorkspaceRequest } from 'csdm/common/types/review-workspace';
import { fetchReviewWorkspace } from 'csdm/node/database/review/fetch-review-workspace';
import { handleError } from '../../handle-error';
export async function fetchReviewWorkspaceHandler(payload: WorkspaceRequest) {
  try {
    return await fetchReviewWorkspace(payload);
  } catch (error) {
    handleError(error, 'Error while loading the review workspace');
  }
}
