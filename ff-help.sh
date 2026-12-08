#!/usr/bin/env bash
# Figure Feed: how to work on the repo, plus a quick look at where this clone stands.
#   bash ff-help.sh          the guide and this clone's status
#   bash ff-help.sh guide    the guide only (no network)

cd "$(dirname "$0")" || exit 1
b=$'\e[1m'; d=$'\e[2m'; y=$'\e[33m'; g=$'\e[32m'; r=$'\e[0m'
[ -t 1 ] || { b=; d=; y=; g=; r=; }

cat <<EOF
${b}FIGURE FEED: HOW TO WORK ON IT${r}

${b}1. Start from the latest main${r}  (the bot commits twice a day, 05:17 and 17:17 UTC)
     git checkout main && git pull origin main

${b}2. Make a change${r}
     git checkout -b my-change
     ...edit...
     python -m pytest -q
     git commit -am "What changed"

${b}3. Publish it${r}  (either is safe, even while the daily run is going)
     git push origin my-change      then open and merge a PR on GitHub
     git push origin my-change:main   straight to main

${b}4. Always name the branch${r} when you pull or push. Plain 'git pull' and
   'git push -u' fail while .git/config.lock exists.

${b}5. When it goes live${r}
     site/ (look, app)     a few minutes after it reaches main
     data / pipeline       next scheduled run, or GitHub → Actions → Update feed → Run workflow

${b}6. Weekly check${r}  GitHub → Actions → a recent run → yellow warnings
     "feed could not be read" / "no paper added since …"  → that journal needs a look
     The site's menu → Journals shows the same at a glance.

${b}7. Journals and what counts as research${r}  edit journals.yaml (rules at its top)

${b}8. Dependabot PRs${r}  merge as they come; read release notes for major versions.
EOF

[ "$1" = guide ] && exit 0

echo
echo "${b}THIS CLONE${r}"
if git fetch -q origin 2>/dev/null; then
  behind=$(git rev-list --count main..origin/main)
  [ "$behind" -gt 0 ] && echo "  ${y}main is $behind commits behind GitHub${r}: git checkout main && git pull origin main" \
                      || echo "  ${g}main is up to date with GitHub${r}"
else
  echo "  ${y}could not reach GitHub${r}; status below may be out of date"
fi
branch=$(git branch --show-current)
echo "  on branch: ${b}${branch:-detached}${r}"
[ -n "$(git status --porcelain)" ] && echo "  ${y}uncommitted changes${r} (git status)"
if [ "$branch" != main ] && [ -n "$branch" ]; then
  ahead=$(git rev-list --count origin/main.."$branch")
  echo "  $ahead commit(s) on $branch not yet on main"
fi
[ -e .git/config.lock ] && echo "  ${d}.git/config.lock present: name branches when pulling/pushing (step 4)${r}"
last=$(git log -1 --format='%ad' --date=format:'%Y-%m-%d %H:%M' --grep='^Feed update' origin/main 2>/dev/null)
echo "  last feed update on GitHub: ${last:-unknown}"
