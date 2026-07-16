<?php
declare(strict_types=1);

function current_user(): array|null {
    if (empty($_SESSION['user_id'])) return null;
    return db_fetchone('SELECT * FROM users WHERE id = ?', [$_SESSION['user_id']]) ?: null;
}

// Sorted union of src/nav/<feature>.json fragments, each
// {label, href, slot, group?}. Every feature drops one file; render_page()
// renders the union so features never edit this file. Items are sorted by slot
// then label for determinism. The optional `group` string collapses related
// links into one dropdown (see nav_groups() / render_page()).
function load_nav(): array {
    $items = [];
    foreach (glob(__DIR__ . '/nav/*.json') ?: [] as $frag) {
        $data = json_decode((string)file_get_contents($frag), true);
        if (!is_array($data)) continue;
        // Accept either a single {label,href,slot,group?} object or a list of them.
        $list = array_is_list($data) ? $data : [$data];
        foreach ($list as $it) {
            if (is_array($it) && isset($it['label'], $it['href'])) {
                $items[] = $it;
            }
        }
    }
    usort($items, function (array $a, array $b): int {
        return [$a['slot'] ?? 100, $a['label'] ?? ''] <=> [$b['slot'] ?? 100, $b['label'] ?? ''];
    });
    return $items;
}

// Fold load_nav() into an ordered list of top-level nav entries, collapsing any
// items that share a `group` string into one dropdown. Returns a list of:
//   - link group:  ['type'=>'link', 'slot'=>int, 'item'=>{label,href,...}]
//   - menu group:  ['type'=>'group', 'slot'=>int, 'label'=>string,
//                   'items'=>[{label,href,...}, ...]]  (items sorted by slot,label)
// Ungrouped items stay top-level links; a group's effective slot is the MIN slot
// of its members, so links and menus interleave by effective slot then label.
function nav_groups(): array {
    $groups = [];   // group label => ['slot'=>min slot, 'items'=>[...]]
    $entries = [];  // built top-level entries (links + group placeholders)
    foreach (load_nav() as $item) {
        $slot  = (int)($item['slot'] ?? 100);
        $group = isset($item['group']) ? (string)$item['group'] : '';
        if ($group === '') {
            $entries[] = ['type' => 'link', 'slot' => $slot,
                          'label' => (string)($item['label'] ?? ''), 'item' => $item];
            continue;
        }
        if (!isset($groups[$group])) {
            $groups[$group] = ['slot' => $slot, 'items' => []];
            // Reserve the group's position; its slot/items are finalized below.
            $entries[] = ['type' => 'group', 'group' => $group];
        }
        $groups[$group]['items'][] = $item;
        $groups[$group]['slot'] = min($groups[$group]['slot'], $slot);
    }
    // Finalize group entries: sort members by slot then label, set effective slot.
    foreach ($entries as &$e) {
        if ($e['type'] !== 'group') continue;
        $g = $groups[$e['group']];
        usort($g['items'], function (array $a, array $b): int {
            return [$a['slot'] ?? 100, $a['label'] ?? ''] <=> [$b['slot'] ?? 100, $b['label'] ?? ''];
        });
        $e = ['type' => 'group', 'slot' => $g['slot'],
              'label' => $e['group'], 'items' => $g['items']];
    }
    unset($e);
    // Order top-level entries by effective slot then label (group label for menus).
    usort($entries, function (array $a, array $b): int {
        return [$a['slot'], $a['label']] <=> [$b['slot'], $b['label']];
    });
    return $entries;
}

// The single shared layout for EVERY page (home, login, and all features).
// It owns the one nav so the chrome and auth state are consistent everywhere —
// do not hand-roll a second nav in a route. The nav renders auth-aware from the
// real session: signed-out shows a "Sign in" link, signed-in shows the username
// and a working "Sign out". `$brand` is the app/product name; feature nav links
// come from src/nav/<feature>.json fragments (see load_nav) so features never
// edit this file.
function render_page(string $title, string $content, string $brand = 'App'): string {
    $user = current_user();
    $featureNav = '';
    foreach (nav_groups() as $entry) {
        if ($entry['type'] === 'link') {
            $href  = htmlspecialchars((string)$entry['item']['href'], ENT_QUOTES);
            $label = htmlspecialchars((string)$entry['item']['label']);
            $featureNav .= "    <a href=\"{$href}\">{$label}</a>\n";
            continue;
        }
        // A group: one dependency-free <details> dropdown (works with no JS).
        $glabel = htmlspecialchars((string)$entry['label']);
        $featureNav .= "    <details class=\"nav-group\"><summary>{$glabel}</summary>\n";
        $featureNav .= "      <div class=\"nav-menu\">\n";
        foreach ($entry['items'] as $item) {
            $href  = htmlspecialchars((string)$item['href'], ENT_QUOTES);
            $label = htmlspecialchars((string)$item['label']);
            $featureNav .= "        <a href=\"{$href}\">{$label}</a>\n";
        }
        $featureNav .= "      </div>\n    </details>\n";
    }
    if ($user) {
        $who  = htmlspecialchars((string)($user['username'] ?? $user['email'] ?? ''));
        $auth = <<<NAV
    <span class="nav-user">{$who}</span>
    <button class="nav-signout" onclick="fetch('/api/auth/logout',{method:'POST'}).then(function(){location.href='/';})">Sign out</button>
NAV;
    } else {
        // Signed-out: only a Sign in link. No Sign-out, no account controls.
        $auth = '    <a href="/">Sign in</a>';
    }
    return <<<HTML
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>{$title}</title>
  <link rel="stylesheet" href="/app.css">
</head>
<body>
  <nav>
    <span class="brand">{$brand}</span>
{$featureNav}{$auth}
  </nav>
  <div class="container">{$content}</div>
</body>
</html>
HTML;
}
