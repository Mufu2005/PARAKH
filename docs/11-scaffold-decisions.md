# Scaffold decisions

29 October 2026. This is the first implementation increment and contains setup only.

The inspected workspace contained the prior eleven architecture Markdown documents, their ZIP, and the supplied proposal/instructions. No existing package manifest, application code, repository configuration or Docker setup existed in `parakh/`. No existing application was overwritten.

The user's current requested layout supersedes the proposed architecture paths: Local Runner lives at `services/local-runner`, and `packages/tool-sdk` reserves adapter contracts. npm workspaces replaces the earlier pnpm proposal because npm is available with the selected Node runtime and avoids another required package-manager bootstrap. Node 24.x/Python 3.12.x are the selected development lines. Dependencies are locked independently.

Additional packages described by architecture (domain, generated contracts, API client, provider adapters) remain future work. Only the bootstrap health shape has JSON Schema and language-specific representations, with contract tests; a general code-generation pipeline is not implemented. Tool SDK contains a disabled manifest only, not a complete ToolAdapter contract. BullMQ, database clients, CrewAI, LM Studio, scanners and billing providers are not installed because no current feature uses them.

Compose provisions only MongoDB and Redis as requested. Replica-set initialization is an explicit command, not hidden in a healthcheck. Host ports bind to loopback and persist data in named volumes. Without Docker in the authoring environment, image pulls, Compose validation and readiness are not claimed. No substitute container engine or unrelated service was installed.

The architecture baseline describes future behavior. The current README and validation record state what actually exists. Next bounded slice: identity/tenant isolation and authorized draft assessment records, with the authorization gates described in the architecture. Do not interpret the starter page or liveness endpoints as assessment readiness.

Reference documentation checked for setup: [Vite getting started](https://vite.dev/guide/) and [FastAPI first steps](https://fastapi.tiangolo.com/tutorial/first-steps/). The selected Node 24 line meets Vite's documented Node version requirements. Exact commands and verification outcomes are recorded locally rather than relying on tutorials alone.
