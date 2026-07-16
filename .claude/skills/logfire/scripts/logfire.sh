#!/bin/bash
# Simple Logfire SQL query wrapper.
# Usage: logfire.sh "SELECT * FROM records LIMIT 10"

if [ -z "$1" ]; then
  echo "Usage: logfire.sh \"SQL_QUERY\""
  exit 1
fi

# load .env from this script directory (error if not found)
. "$(dirname "$0")/load_dotenv.sh"


if [ -z "$LOGFIRE_TOKEN" ]; then
  echo "ERROR: LOGFIRE_TOKEN environment variable not set"
  exit 1
fi

curl -G -s "https://logfire-us.pydantic.dev/v1/query" \
  -H "Authorization: Bearer ${LOGFIRE_TOKEN}" \
  --data-urlencode "sql=$1" \
  --data-urlencode "json_rows=true" \
| jq '
    if has("rows") and has("columns") then
      # Transpose row format back to column format for backwards-compat.
      .columns as $cols
      | .rows as $rows
      | { columns:
          ($cols | map(. + { values: ([. as $c | $rows[] | .[$c.name]]) }))
        }
    else
      .
    end
  '
