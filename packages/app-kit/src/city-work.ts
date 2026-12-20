export function cityWorkStatus(t: (source: string) => string, key: string) {
  switch (key) {
    case "active":
      return t("Active");
    case "paused":
      return t("Paused");
    case "revoked":
      return t("Revoked");
    case "draft":
      return t("Draft");
    case "previewed":
      return t("Tested");
    case "running":
      return t("In progress");
    case "consulting":
      return t("Asking an assistant");
    case "waiting_review":
      return t("Review needed");
    case "checking":
      return t("Checking status");
    case "waiting":
      return t("Waiting");
    case "processing":
      return t("Processing");
    case "quality_hold":
      return t("Check quality");
    case "ready":
      return t("Ready");
    case "unassigned":
      return t("Unassigned");
    case "needs_recording":
      return t("Recording needed");
    case "needs_slides":
      return t("Slides needed");
    case "needs_check":
      return t("Check recording");
    case "writing":
      return t("Preparing draft");
    case "review":
      return t("Draft ready for review");
    case "failed":
      return t("Couldn’t prepare draft");
    case "published":
      return t("Published");
    case "needs_attention":
      return t("Needs attention");
    case "queued":
      return t("Queued");
    case "completed":
      return t("Completed");
    case "stopped":
    case "terminated":
      return t("Stopped");
    default:
      return key;
  }
}
