set -eu

root=$(git rev-parse --show-toplevel)
git_dir=$(git rev-parse --path-format=absolute --git-common-dir)

run() {
  docker run --rm --user "$(id -u):$(id -g)" --env HOME=/tmp --volume "$root:$root:ro" --volume "$git_dir:$git_dir:ro" --workdir "$root" "$@"
}

case "$1" in
  secrets)
    run --network none zricethezav/gitleaks:v8.30.1@sha256:c00b6bd0aeb3071cbcb79009cb16a60dd9e0a7c60e2be9ab65d25e6bc8abbb7f \
      git --no-banner --redact --ignore-gitleaks-allow --log-opts=HEAD .
    ;;
  code)
    run semgrep/semgrep:1.190.0@sha256:7addb2e70ff1a67e571b3b5ace219c6148b3cb0ba533008a6e1cf5d6ef164402 \
      semgrep scan --config p/default \
      --metrics off --disable-version-check --disable-nosem --strict --error --quiet \
      --exclude-rule javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp \
      src scripts .github
    ;;
  workflows)
    run --network none rhysd/actionlint:1.7.12@sha256:b1934ee5f1c509618f2508e6eb47ee0d3520686341fec936f3b79331f9315667
    run --network none ghcr.io/zizmorcore/zizmor:1.33.1@sha256:ecd3ffe6158de1322e05a044ed43749bee12b1dccb7e1a7859bc6ac4b2a1c516 \
      --offline --strict-collection --persona pedantic .
    ;;
  *)
    echo "usage: scan.sh secrets|code|workflows" >&2
    exit 2
    ;;
esac
