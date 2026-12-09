# Sourced by husky hooks (POSIX sh, run from the repo root) so they use the
# Node version pinned in .nvmrc / .node-version instead of whatever node is on
# the PATH that launched git (e.g. an editor started with a different default).
# Supports nvm, fnm and n; with none of them, the PATH is left unchanged.

# Husky runs hooks with `sh -e`; nvm is not `set -e` safe, so relax it here.
case $- in *e*) _use_node_e=1; set +e ;; *) _use_node_e= ;; esac

if [ -s "${NVM_DIR:-$HOME/.nvm}/nvm.sh" ]; then
  export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
  . "$NVM_DIR/nvm.sh" --no-use
  nvm use --silent >/dev/null 2>&1 \
    || echo "husky: nvm can't activate Node $(cat .nvmrc); run 'nvm install'" >&2
elif command -v fnm >/dev/null 2>&1 || [ -x "$HOME/.local/share/fnm/fnm" ]; then
  PATH="$HOME/.local/share/fnm:$PATH"
  eval "$(fnm env --shell bash)"
  fnm use --install-if-missing --log-level=quiet \
    || echo "husky: fnm can't activate Node $(cat .node-version)" >&2
elif command -v n >/dev/null 2>&1; then
  # Use n's cached copy of the pinned version for this hook only (no global switch, no sudo)
  _use_node_bin="$(n which auto 2>/dev/null)" && PATH="$(dirname "$_use_node_bin"):$PATH" \
    || echo "husky: n has no cached Node $(cat .node-version); run 'n auto'" >&2
fi

[ -n "$_use_node_e" ] && set -e
unset _use_node_e _use_node_bin
