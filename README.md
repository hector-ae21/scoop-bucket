# scoop-bucket

Scoop manifests for the command-line tools of [hector-ae21](https://github.com/hector-ae21), for Windows.

## Usage

```powershell
scoop bucket add hector-ae21 https://github.com/hector-ae21/scoop-bucket
scoop install hector-ae21/<app>
```

## Manifests

The manifests live in `bucket/`.

<!-- recipes:start -->

| App | Version | Description |
| --- | --- | --- |
| [`kitsuform`](https://hector-ae21.github.io/kitsuform-docs/) | 1.3.0 | Declarative plan/apply governance for GitLab: groups, projects and protected branches, from one YAML file |
| [`octoform`](https://hector-ae21.github.io/octoform-docs/) | 1.6.0 | Declarative plan/apply governance for GitHub repositories: settings, branch rules, environments and files, from one YAML file |
| [`sharedgraph`](https://hector-ae21.github.io/ai_sharedgraph-docs/) | 1.3.0 | Share the code graph of a project through Git, so every computer and coding agent queries it instead of building it again |

<!-- recipes:end -->

## License

[MIT](LICENSE)
