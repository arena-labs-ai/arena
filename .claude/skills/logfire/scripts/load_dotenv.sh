DOTENV_FILE="$(dirname "$0")/.env"
if [ ! -f "$DOTENV_FILE" ]; then
  echo "ERROR: .env file not found in $(dirname "$0")"
  exit 1
fi

set -a
source "$DOTENV_FILE"
set +a
