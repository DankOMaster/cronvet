---
name: New Platform Extractor
about: Request or propose a new platform extractor (e.g., Kubernetes, GitLab CI, AWS EventBridge)
labels: enhancement, good first issue
---

## Platform Name
<!-- e.g., Kubernetes CronJob, GitLab CI, Render, Fly.io, systemd -->

## Config File Path(s) & Format
<!-- e.g., k8s/**/*.yaml, render.yaml -->

## Sample Configuration
```yaml
# Paste a minimal real-world config snippet showing how cron schedules are defined
```

## Platform-Specific Rules / Quirks
- Timezone behavior (UTC-only or configurable?):
- Cron dialect (5-field POSIX, 6-field with seconds, Quartz, aliases like `@daily`?):
- Any documented limits (e.g., minimum interval, max jobs)?:
