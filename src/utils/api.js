import { IS_PLATFORM } from "../constants/config";

import { persistAuthToken, readValidAuthToken } from "./authToken";

// Utility function for authenticated API calls
export const authenticatedFetch = (url, options = {}) => {
  const token = readValidAuthToken();

  const defaultHeaders = {};

  // Only set Content-Type for non-FormData requests
  if (!(options.body instanceof FormData)) {
    defaultHeaders['Content-Type'] = 'application/json';
  }

  if (!IS_PLATFORM && token) {
    defaultHeaders['Authorization'] = `Bearer ${token}`;
  }

  return fetch(url, {
    ...options,
    headers: {
      ...defaultHeaders,
      ...options.headers,
    },
  }).then((response) => {
    const refreshedToken = response.headers.get('X-Refreshed-Token');
    if (refreshedToken) {
      persistAuthToken(refreshedToken);
    }
    return response;
  });
};

// API endpoints
export const api = {
  // Auth endpoints (no token required)
  auth: {
    status: () => fetch('/api/auth/status'),
    login: (username, password) => fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    }),
    register: (username, password) => fetch('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    }),
    user: () => authenticatedFetch('/api/auth/user'),
    logout: () => authenticatedFetch('/api/auth/logout', { method: 'POST' }),
  },

  // Protected endpoints
  // config endpoint removed - no longer needed (frontend uses window.location)
  // After the projectName → projectId migration the path/query identifier is
  // the DB-assigned `projectId`; parameter names reflect that for clarity.
  projects: () => authenticatedFetch('/api/projects'),
  archivedProjects: () => authenticatedFetch('/api/projects/archived'),
  // Pinned session IDs are persisted server-side so they sync across devices.
  getPinnedSessions: () => authenticatedFetch('/api/settings/pinned-sessions'),
  setPinnedSessions: (sessionIds) =>
    authenticatedFetch('/api/settings/pinned-sessions', {
      method: 'PUT',
      body: JSON.stringify({ sessionIds }),
    }),
  // Sidebar folding of quiet sessions and the server's auto-archive window.
  getSessionTidy: () => authenticatedFetch('/api/settings/session-tidy'),
  setSessionTidy: (settings) =>
    authenticatedFetch('/api/settings/session-tidy', {
      method: 'PUT',
      body: JSON.stringify(settings),
    }),
  // Last used view (chat / terminal) per session, synced across devices.
  getSessionViews: () => authenticatedFetch('/api/settings/session-views'),
  setSessionView: (sessionId, view) =>
    authenticatedFetch('/api/settings/session-views', {
      method: 'PUT',
      body: JSON.stringify({ sessionId, view }),
    }),
  // Saves files of any type in the project's temp-files/ folder and returns
  // their absolute paths (Shell and Chat attachments).
  uploadAttachments: (projectId, files) => {
    const formData = new FormData();
    files.forEach((file) => formData.append('files', file));
    return authenticatedFetch(`/api/projects/${encodeURIComponent(projectId)}/attach-files`, {
      method: 'POST',
      body: formData,
    });
  },
  projectSessions: (projectId, { limit = 20, offset = 0 } = {}) => {
    const params = new URLSearchParams();
    params.set('limit', String(limit));
    params.set('offset', String(offset));
    return authenticatedFetch(`/api/projects/${encodeURIComponent(projectId)}/sessions?${params.toString()}`);
  },
  projectTaskmaster: (projectId) =>
    authenticatedFetch(`/api/projects/${encodeURIComponent(projectId)}/taskmaster`),
  // Unified endpoint for persisted session messages.
  // Provider/project metadata are resolved by the backend from sessionId.
  unifiedSessionMessages: (sessionId, _provider = 'claude', { limit = null, offset = 0 } = {}) => {
    const params = new URLSearchParams();
    if (limit !== null) {
      params.append('limit', String(limit));
      params.append('offset', String(offset));
    }
    const queryString = params.toString();
    return authenticatedFetch(`/api/providers/sessions/${encodeURIComponent(sessionId)}/messages${queryString ? `?${queryString}` : ''}`);
  },
  renameProject: (projectId, displayName) =>
    authenticatedFetch(`/api/projects/${projectId}/rename`, {
      method: 'PUT',
      body: JSON.stringify({ displayName }),
    }),
  restoreProject: (projectId) =>
    authenticatedFetch(`/api/projects/${encodeURIComponent(projectId)}/restore`, {
      method: 'POST',
    }),
  // Session deletion now mirrors project deletion:
  // - default: archive only (`isArchived = 1`)
  // - hardDelete: remove the row and, by default, its persisted transcript file
  deleteSession: (sessionId, hardDelete = false) => {
    const params = new URLSearchParams();
    if (hardDelete) {
      params.set('force', 'true');
    }
    const qs = params.toString();
    return authenticatedFetch(`/api/providers/sessions/${sessionId}${qs ? `?${qs}` : ''}`, {
      method: 'DELETE',
    });
  },
  getArchivedSessions: () =>
    authenticatedFetch('/api/providers/sessions/archived'),
  sessionDetails: (sessionId) =>
    authenticatedFetch(`/api/providers/sessions/${encodeURIComponent(sessionId)}`),
  recentConversations: ({ limit = 40, offset = 0 } = {}) => {
    const params = new URLSearchParams({
      limit: String(limit),
      offset: String(offset),
    });
    return authenticatedFetch(`/api/providers/sessions/recent?${params.toString()}`);
  },
  providerSessionId: (sessionId) =>
    authenticatedFetch(`/api/providers/sessions/${encodeURIComponent(sessionId)}/provider-id`),
  restoreSession: (sessionId) =>
    authenticatedFetch(`/api/providers/sessions/${sessionId}/restore`, {
      method: 'POST',
    }),
  // Re-parents a session: the backend relocates the transcript file and
  // rewrites its recorded cwd, then updates the session row.
  moveSessionToProject: (sessionId, projectId) =>
    authenticatedFetch(`/api/providers/sessions/${encodeURIComponent(sessionId)}/project`, {
      method: 'PATCH',
      body: JSON.stringify({ projectId }),
    }),
  // Forks a Claude session into a derived session, optionally up to one
  // message id. Resolves to { sessionId, parentSessionId, title, ... }.
  forkSession: (sessionId, { upToMessageId, title } = {}) =>
    authenticatedFetch(`/api/providers/sessions/${encodeURIComponent(sessionId)}/fork`, {
      method: 'POST',
      body: JSON.stringify({ upToMessageId, title }),
    }),
  // Starts a derived session by hand: it works on `task` in the background and
  // reports back to the parent session.
  createDerivedSession: (sessionId, { title, task }) =>
    authenticatedFetch(`/api/providers/sessions/${encodeURIComponent(sessionId)}/derived`, {
      method: 'POST',
      body: JSON.stringify({ title, task }),
    }),
  renameSession: (sessionId, summary) =>
    authenticatedFetch(`/api/providers/sessions/${sessionId}`, {
      method: 'PUT',
      body: JSON.stringify({ summary }),
    }),
  // Regenerates the session title from its own transcript. `force` overwrites a
  // title the user set or a previous generation produced.
  generateSessionTitle: (sessionId, force = false) => {
    const qs = force ? '?force=true' : '';
    return authenticatedFetch(
      `/api/providers/sessions/${encodeURIComponent(sessionId)}/title${qs}`,
      { method: 'POST' },
    );
  },
  // `hardDelete` => server `?force=true` (remove DB row + Claude *.jsonl + sessions rows for path).
  deleteProject: (projectId, hardDelete = false) => {
    const params = new URLSearchParams();
    if (hardDelete) params.set('force', 'true');
    const qs = params.toString();
    return authenticatedFetch(`/api/projects/${projectId}${qs ? `?${qs}` : ''}`, {
      method: 'DELETE',
    });
  },
  searchConversationsUrl: (query, limit = 50) => {
    const token = readValidAuthToken();
    const params = new URLSearchParams({ q: query, limit: String(limit) });
    if (token) params.set('token', token);
    return `/api/providers/search/sessions?${params.toString()}`;
  },
  createProject: (projectData) =>
    authenticatedFetch('/api/projects/create-project', {
      method: 'POST',
      body: JSON.stringify(projectData),
    }),
  migrateLegacyProjectStars: (projectIds) =>
    authenticatedFetch('/api/projects/migrate-legacy-stars', {
      method: 'POST',
      body: JSON.stringify({ projectIds }),
    }),
  toggleProjectStar: (projectId) =>
    authenticatedFetch(`/api/projects/${encodeURIComponent(projectId)}/toggle-star`, {
      method: 'POST',
    }),
  readFile: (projectId, filePath) =>
    authenticatedFetch(`/api/projects/${projectId}/file?filePath=${encodeURIComponent(filePath)}`),
  readFileBlob: (projectId, filePath) =>
    authenticatedFetch(`/api/projects/${projectId}/files/content?path=${encodeURIComponent(filePath)}`),
  saveFile: (projectId, filePath, content) =>
    authenticatedFetch(`/api/projects/${projectId}/file`, {
      method: 'PUT',
      body: JSON.stringify({ filePath, content }),
    }),
  getFiles: (projectId, options = {}) =>
    authenticatedFetch(`/api/projects/${projectId}/files`, options),

  // File operations
  createFile: (projectId, { path, type, name }) =>
    authenticatedFetch(`/api/projects/${projectId}/files/create`, {
      method: 'POST',
      body: JSON.stringify({ path, type, name }),
    }),

  renameFile: (projectId, { oldPath, newName }) =>
    authenticatedFetch(`/api/projects/${projectId}/files/rename`, {
      method: 'PUT',
      body: JSON.stringify({ oldPath, newName }),
    }),

  deleteFile: (projectId, { path, type }) =>
    authenticatedFetch(`/api/projects/${projectId}/files`, {
      method: 'DELETE',
      body: JSON.stringify({ path, type }),
    }),

  uploadFiles: (projectId, formData) =>
    authenticatedFetch(`/api/projects/${projectId}/files/upload`, {
      method: 'POST',
      body: formData,
      headers: {}, // Let browser set Content-Type for FormData
    }),

  // TaskMaster endpoints — all addressed by DB projectId post-migration.
  taskmaster: {
    // Initialize TaskMaster in a project
    init: (projectId) =>
      authenticatedFetch(`/api/taskmaster/init/${projectId}`, {
        method: 'POST',
      }),

    // Add a new task
    addTask: (projectId, { prompt, title, description, priority, dependencies }) =>
      authenticatedFetch(`/api/taskmaster/add-task/${projectId}`, {
        method: 'POST',
        body: JSON.stringify({ prompt, title, description, priority, dependencies }),
      }),

    // Parse PRD to generate tasks
    parsePRD: (projectId, { fileName, numTasks, append }) =>
      authenticatedFetch(`/api/taskmaster/parse-prd/${projectId}`, {
        method: 'POST',
        body: JSON.stringify({ fileName, numTasks, append }),
      }),

    // Get available PRD templates
    getTemplates: () =>
      authenticatedFetch('/api/taskmaster/prd-templates'),

    // Apply a PRD template
    applyTemplate: (projectId, { templateId, fileName, customizations }) =>
      authenticatedFetch(`/api/taskmaster/apply-template/${projectId}`, {
        method: 'POST',
        body: JSON.stringify({ templateId, fileName, customizations }),
      }),

    // Update a task
    updateTask: (projectId, taskId, updates) =>
      authenticatedFetch(`/api/taskmaster/update-task/${projectId}/${taskId}`, {
        method: 'PUT',
        body: JSON.stringify(updates),
      }),
  },

  github: {
    getConfig: (projectId) =>
      authenticatedFetch(`/api/github/config/${projectId}`),

    saveConfig: (projectId, config) =>
      authenticatedFetch(`/api/github/config/${projectId}`, {
        method: 'PUT',
        body: JSON.stringify(config),
      }),

    deleteConfig: (projectId) =>
      authenticatedFetch(`/api/github/config/${projectId}`, { method: 'DELETE' }),

    testConnection: (projectId, { owner, repo, token }) =>
      authenticatedFetch(`/api/github/test/${projectId}`, {
        method: 'POST',
        body: JSON.stringify({ owner, repo, token }),
      }),

    sync: (projectId) =>
      authenticatedFetch(`/api/github/sync/${projectId}`, { method: 'POST' }),

    getIssues: (projectId) =>
      authenticatedFetch(`/api/github/issues/${projectId}`),

    getComments: (projectId, issueNumber) =>
      authenticatedFetch(`/api/github/issues/${projectId}/${issueNumber}/comments`),

    addComment: (projectId, issueNumber, body) =>
      authenticatedFetch(`/api/github/issues/${projectId}/${issueNumber}/comments`, {
        method: 'POST',
        body: JSON.stringify({ body }),
      }),

    updateIssue: (projectId, issueNumber, patch) =>
      authenticatedFetch(`/api/github/issues/${projectId}/${issueNumber}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      }),

    prioritizeIssues: (projectId, issues) =>
      authenticatedFetch(`/api/github/prioritize/${projectId}`, {
        method: 'POST',
        body: JSON.stringify({ issues }),
      }),
  },

  notes: {
    listFiles: (projectId) =>
      authenticatedFetch(`/api/notes/${encodeURIComponent(projectId)}/files`),

    get: (projectId, file = 'notes.md') => {
      const params = new URLSearchParams({ file });
      return authenticatedFetch(`/api/notes/${encodeURIComponent(projectId)}?${params}`);
    },

    save: (projectId, content, file = 'notes.md') => {
      const params = new URLSearchParams({ file });
      return authenticatedFetch(`/api/notes/${encodeURIComponent(projectId)}?${params}`, {
        method: 'PUT',
        body: JSON.stringify({ content }),
      });
    },
  },

  // Browse filesystem for project suggestions
  browseFilesystem: (dirPath = null) => {
    const params = new URLSearchParams();
    if (dirPath) params.append('path', dirPath);

    return authenticatedFetch(`/api/browse-filesystem?${params}`);
  },

  createFolder: (folderPath) =>
    authenticatedFetch('/api/create-folder', {
      method: 'POST',
      body: JSON.stringify({ path: folderPath }),
    }),

  // User endpoints
  user: {
    gitConfig: () => authenticatedFetch('/api/user/git-config'),
    updateGitConfig: (gitName, gitEmail) =>
      authenticatedFetch('/api/user/git-config', {
        method: 'POST',
        body: JSON.stringify({ gitName, gitEmail }),
      }),
    onboardingStatus: () => authenticatedFetch('/api/user/onboarding-status'),
    completeOnboarding: () =>
      authenticatedFetch('/api/user/complete-onboarding', {
        method: 'POST',
      }),
  },

  // Generic GET method for any endpoint
  get: (endpoint) => authenticatedFetch(`/api${endpoint}`),

  // Generic POST method for any endpoint
  post: (endpoint, body) => authenticatedFetch(`/api${endpoint}`, {
    method: 'POST',
    ...(body instanceof FormData ? { body } : { body: JSON.stringify(body) }),
  }),

  // Generic PUT method for any endpoint
  put: (endpoint, body) => authenticatedFetch(`/api${endpoint}`, {
    method: 'PUT',
    body: JSON.stringify(body),
  }),

  // Generic DELETE method for any endpoint
  delete: (endpoint, options = {}) => authenticatedFetch(`/api${endpoint}`, {
    method: 'DELETE',
    ...options,
  }),
};
