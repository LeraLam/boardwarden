# Contributing to boardwarden

Thank you for your interest in boardwarden. Please read this page before you open an issue or a pull request, and follow the [code of conduct](CODE_OF_CONDUCT.md).

## Issues and pull requests

- Write issues and pull requests in English.
- The maintainer triages new issues about once a week. No time to fix is promised.
- Never report a security vulnerability in a public issue: follow [SECURITY.md](SECURITY.md).

## Development

You need Node.js 22.12 or later to _use_ the packages, and the `node:26` container to _develop_ them. Start by cloning the repository:

```sh
git clone https://github.com/LeraLam/boardwarden.git
cd boardwarden
```

Every command runs in a `node:26` container, from the repository root:

```sh
docker run --rm -v "${PWD}:/app" -v /app/node_modules -w /app node:26 sh -c "npm ci && npm run check && npm run pack:check"
```

Both `npm run check` and `npm run pack:check` must pass before you open a pull request.

`npm run check` chains these steps: type-check, lint, formatting check, tests with coverage, API documentation check (`npm run docs:check`), build of the packages, and build of the examples. The coverage thresholds are 95% of statements, 90% of branches, 95% of functions and 95% of lines.

`npm run pack:check` lists what each package would publish.

## Making a change

- Write commit messages and the pull request title in the [Conventional Commits](https://www.conventionalcommits.org/) format, for example `fix(client): reconnect after a closed socket`.
- Write a failing test before the code. A fix starts with a test that reproduces the bug.
- Document every exported symbol with a TSDoc comment: `npm run docs:check` fails otherwise.
- For any change a user can see, add a line under `## [Unreleased]` in `CHANGELOG.md`. If that section is missing, create it just above the latest version.

## License

A contribution is published under the project's MIT license, [LICENSE](LICENSE): what you give is what the project gives (inbound = outbound). There is no sign-off and no DCO to add to your commits.
