/** A native server request that waits for a human (approval, user input, elicitation), by its method name. Shared by the
 * proxy, which reports the wait, and the release comparison, which must not lose such a request silently. */
export const ATTENTION = /requestApproval|requestUserInput|elicitation/;
export const needsHuman = (method: unknown) => ATTENTION.test(String(method ?? ''));
