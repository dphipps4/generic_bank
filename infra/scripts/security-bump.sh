#!/usr/bin/env bash
# just security-bump [VERSION]
#
# Move the AegisForge this repository includes to another published version, and open the pull
# request for it: the one line in infra/aegisforge/compose.yaml, the security tests, a branch, a
# commit, a push. VERSION is written 1.0.0-rc.5 or v1.0.0-rc.5; with none it is AegisForge's
# newest release, candidates included.
#
# WHAT IT REFUSES. A version that cannot be pulled without signing in (not published, or a package
# still private): `just security up` would fail on it for everyone else. A working tree with
# changes of yours in it: the pull request must hold this one line and nothing more.
#
# GB_BUMP_NO_PR=1 stops after the commit, with nothing pushed. It never merges anything.
source "$(dirname "$0")/lib.sh"

# One function, called on the last line: the script is read whole before it switches branches, so
# it does not matter that the branch it switches to may not hold this file.
main() {
  upstream="dphipps4/aegisforge"
  file="infra/aegisforge/compose.yaml"
  need git "Install git."
  need gh "Install the GitHub CLI and sign in: gh auth login"
  need curl "Install curl."

  local version="${1:-}"
  if [[ -z "$version" ]]; then
    version="$(gh release list -R "$upstream" --limit 1 --json tagName --jq '.[0].tagName // empty')"
    [[ -n "$version" ]] || die "AegisForge has no release to move to"
  fi
  version="${version#v}"
  [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-rc\.[0-9]+)?$ ]] || die "'$version' is not a version: write 1.2.3 or 1.2.3-rc.1"

  # Exactly one line names the version; the test in tests/security holds that line's shape.
  current="$(sed -n 's|^.*oci://ghcr\.io/'"$upstream"'/compose:\([0-9][0-9A-Za-z.-]*\)}.*$|\1|p' "$file")"
  [[ -n "$current" && "$(wc -l <<< "$current" | tr -d ' ')" == 1 ]] || die "$file does not name exactly one version of AegisForge"
  if [[ "$current" == "$version" ]]; then ok "AegisForge is already included at $version"; exit 0; fi

  # Can someone who is not signed in pull it? The registry answers 200 only then.
  pullable() { # package, tag
    local token
    token="$(curl -fsS "https://ghcr.io/token?scope=repository:$upstream/$1:pull" 2>/dev/null | sed -n 's/.*"token":"\([^"]*\)".*/\1/p')"
    [[ -n "$token" ]] || return 1
    [[ "$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $token" \
          -H 'Accept: application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.docker.distribution.manifest.v2+json' \
          "https://ghcr.io/v2/$upstream/$1/manifests/$2")" == 200 ]]
  }
  info "AegisForge $current -> $version"
  for package in compose tune intake falco crowdsec wazuh-manager wazuh-agent; do
    pullable "$package" "$version" \
      || die "$package:$version cannot be pulled without signing in (not published yet, or the package is private). Nothing was changed."
  done
  ok "$version is published and anyone can pull it"

  [[ -z "$(git status --porcelain)" ]] || die "there are uncommitted changes here. Commit or stash them first; nothing was changed."
  base="$(gh repo view --json defaultBranchRef --jq .defaultBranchRef.name)"
  branch="aegisforge-$version"
  git fetch --quiet origin "$base"
  git show-ref --quiet "refs/heads/$branch" && die "the branch $branch exists already. Delete it, or finish what it holds."
  git switch --quiet -c "$branch" "origin/$base"

  sed -i.bak "s|\(oci://ghcr\.io/$upstream/compose:\)$current}|\1$version}|" "$file" && rm -f "$file.bak"
  grep -q "compose:$version}" "$file" || die "$file was not changed; look at its include line"
  ok "$file includes $version"

  info "The security tests"
  npx vitest run tests/security

  title="AegisForge is included at $version"
  git commit --quiet -m "$title" -- "$file"
  ok "committed on $branch"
  if [[ "${GB_BUMP_NO_PR:-}" == 1 ]]; then warn "not pushed (GB_BUMP_NO_PR=1)"; exit 0; fi

  git push --quiet -u origin "$branch"
  notes="https://github.com/$upstream/releases/tag/v$version"
  gh pr create --base "$base" --head "$branch" --title "$title" --body "Moves the included AegisForge from \`$current\` to \`$version\`: the one line in \`$file\`.

What the version brings: $notes

Checked before this was opened: every package of \`$version\` can be pulled without signing in, and \`tests/security\` passes.

After merging, on each machine that runs it: \`just security up\`."
}

main "$@"
