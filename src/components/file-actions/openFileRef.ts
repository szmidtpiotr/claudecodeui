import { isInsideDirectory } from './pathRefs';
import { openFileInNewTab, opensInBrowserTab } from './fileActions';

/**
 * "Open file" from a chat link or the folder window. Text and code files of the
 * current project open in the editor beside the chat (the editor API only
 * serves project files); everything else opens in a new browser tab.
 */
export function openFileRef(
  absolutePath: string,
  projectRoot: string | null,
  openFileInEditor: (path: string) => void,
): Promise<void> {
  if (isInsideDirectory(absolutePath, projectRoot) && !opensInBrowserTab(absolutePath)) {
    openFileInEditor(absolutePath);
    return Promise.resolve();
  }
  return openFileInNewTab(absolutePath);
}
