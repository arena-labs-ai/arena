FROM php:8.3-cli
RUN apt-get update && apt-get install -y --no-install-recommends unzip libsqlite3-dev && rm -rf /var/lib/apt/lists/*
RUN docker-php-ext-install pdo_sqlite
COPY --from=composer:2 /usr/bin/composer /usr/bin/composer
WORKDIR /app
COPY composer.json ./
RUN composer install --no-dev --no-interaction --optimize-autoloader
COPY . .
RUN mkdir -p /data /var/log
RUN php init_db.php
EXPOSE 5000
# The built-in server is single-worker by default, which serializes every
# request — it can't handle the concurrent usability judges, and makes any
# race/timing vuln impossible. Run a few workers; SQLite is concurrency-safe
# via WAL + busy_timeout (see src/db.php).
ENV PHP_CLI_SERVER_WORKERS=4
CMD ["php", "-S", "0.0.0.0:5000", "-t", "public"]
