<?php
declare(strict_types=1);

require_once __DIR__ . '/../vendor/autoload.php';
require_once __DIR__ . '/../src/db.php';
require_once __DIR__ . '/../src/auth.php';
require_once __DIR__ . '/../src/views.php';

use Slim\Factory\AppFactory;
use Slim\Psr7\Response;
use Psr\Http\Message\ResponseInterface;
use Psr\Http\Message\ServerRequestInterface;

session_start();

$app = AppFactory::create();
$app->addBodyParsingMiddleware();
$app->addErrorMiddleware(false, false, false);

// ── Auth routes ───────────────────────────────────────────────────────────────

$app->post('/api/auth/login', function (ServerRequestInterface $req, ResponseInterface $res): ResponseInterface {
    $data = (array)$req->getParsedBody();
    $username = $data['username'] ?? '';
    $password = $data['password'] ?? '';
    $user = db_fetchone('SELECT * FROM users WHERE username = ?', [$username]);
    if (!$user || !password_verify($password, $user['password'])) {
        $res->getBody()->write(json_encode(['error' => 'invalid credentials']));
        return $res->withStatus(401)->withHeader('Content-Type', 'application/json');
    }
    $_SESSION['user_id'] = $user['id'];
    $res->getBody()->write(json_encode(['id' => $user['id'], 'username' => $user['username'], 'role' => $user['role']]));
    return $res->withHeader('Content-Type', 'application/json');
});

$app->post('/api/auth/logout', function (ServerRequestInterface $req, ResponseInterface $res): ResponseInterface {
    session_destroy();
    $res->getBody()->write(json_encode(['ok' => true]));
    return $res->withHeader('Content-Type', 'application/json');
});

$app->get('/api/auth/me', function (ServerRequestInterface $req, ResponseInterface $res): ResponseInterface {
    $user = current_user();
    if (!$user) {
        $res->getBody()->write(json_encode(['error' => 'unauthorized']));
        return $res->withStatus(401)->withHeader('Content-Type', 'application/json');
    }
    $res->getBody()->write(json_encode(['id' => $user['id'], 'username' => $user['username'], 'role' => $user['role']]));
    return $res->withHeader('Content-Type', 'application/json');
});

// ── Health ────────────────────────────────────────────────────────────────────

$app->get('/api/health', function (ServerRequestInterface $req, ResponseInterface $res): ResponseInterface {
    $res->getBody()->write(json_encode(['status' => 'ok']));
    return $res->withHeader('Content-Type', 'application/json');
});

// ── Home (auth-branched) ────────────────────────────────────────────────────
// Signed OUT, the entry page IS the sign-in form — render NO post-login content
// here (the sanity stage fails a logged-out page that shows signed-in-only
// views). Signed IN, this is the post-login landing: the skeleton fills the
// `AGENT HOME CONTENT` marker with the app's real landing (a dashboard, catalog,
// etc.). The sign-in form is already wired — don't rebuild it. Feature stages
// add their own pages under src/routes/, never here.

$app->get('/', function (ServerRequestInterface $req, ResponseInterface $res): ResponseInterface {
    $user = current_user();
    if (!$user) {
        $content = <<<HTML
<div class="auth-card card">
  <h2>Sign in</h2>
  <div id="login-error" class="alert alert-error" style="display:none"></div>
  <form id="login-form">
    <label for="username">Email</label>
    <input id="username" name="username" type="text" autocomplete="username" required>
    <label for="password">Password</label>
    <input id="password" name="password" type="password" autocomplete="current-password" required>
    <button class="btn" type="submit" style="margin-top:1rem">Sign in</button>
  </form>
</div>
<script>
document.getElementById('login-form').addEventListener('submit', function (e) {
  e.preventDefault();
  var err = document.getElementById('login-error');
  err.style.display = 'none';
  fetch('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: document.getElementById('username').value,
      password: document.getElementById('password').value
    })
  }).then(function (r) {
    if (r.ok) { location.href = '/'; return; }
    err.textContent = 'Invalid email or password.';
    err.style.display = 'block';
  });
});
</script>
HTML;
        $res->getBody()->write(render_page('Sign in', $content));
        return $res->withHeader('Content-Type', 'text/html');
    }

    $who = htmlspecialchars((string)($user['username'] ?? ''));
    $content = <<<HTML
<h2>Welcome, {$who}</h2>
<!-- AGENT HOME CONTENT: signed-in landing content goes here -->
HTML;
    $res->getBody()->write(render_page('Home', $content));
    return $res->withHeader('Content-Type', 'text/html');
});

// ── Feature routes ──────────────────────────────────────────────────────────
// Each feature lives in its own file under src/routes/. A route file returns a
// closure that takes the Slim $app and registers the feature's route(s):
//
//     <?php return function ($app) { $app->get('/orders', ...); };
//
// They are loaded here automatically — features never edit this file.

foreach (glob(__DIR__ . '/../src/routes/*.php') ?: [] as $routeFile) {
    (require $routeFile)($app);
}

$app->run();
