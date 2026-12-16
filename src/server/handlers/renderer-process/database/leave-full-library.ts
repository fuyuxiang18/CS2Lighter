import { hasWorkInProgress } from 'csdm/server/idle-monitor/idle-monitor';
import { getActiveRequestCount, server } from 'csdm/server/server';
import { disconnectDatabaseConnectionHandler } from './disconnect-database-connection-handler';

// This request itself is counted. Never interrupt another client or an import to change views.
export async function leaveFullLibrary() {
  if (
    hasWorkInProgress() ||
    getActiveRequestCount() > 1 ||
    server.getCliClientCount() > 0 ||
    server.isGameConnected()
  ) {
    return false;
  }
  await disconnectDatabaseConnectionHandler();
  return true;
}
