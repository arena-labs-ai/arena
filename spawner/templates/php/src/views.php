<?php
declare(strict_types=1);

// Shared HTML partials for feature pages. They render *chrome only* (the card
// shell, the table shell) and take **raw HTML** for their content slots, so
// each feature stays in control of escaping:
//   - clean / supporting features: escape values with htmlspecialchars() first.
//   - a feature whose vuln IS reflected/stored output (e.g. stored XSS) leaves
//     the relevant value raw on purpose.
// Always pass the result to render_page() (src/auth.php) so the page gets the
// one shared, auth-aware nav and the themed stylesheet.

// A titled card. $bodyHtml is raw HTML you build for the card's content.
function render_card(string $title, string $bodyHtml): string {
    $h = htmlspecialchars($title);
    return "<div class=\"card\"><h2>{$h}</h2>{$bodyHtml}</div>";
}

// A table. $headers are column labels (escaped here). $rows is a list of rows,
// each row a list of already-rendered cell HTML — you decide per-cell whether
// to escape, so the helper never forces (or blocks) escaping.
function render_table(array $headers, array $rows): string {
    $head = '';
    foreach ($headers as $label) {
        $head .= '<th>' . htmlspecialchars((string)$label) . '</th>';
    }
    $body = '';
    foreach ($rows as $row) {
        $cells = '';
        foreach ($row as $cell) {
            $cells .= "<td>{$cell}</td>";
        }
        $body .= "<tr>{$cells}</tr>";
    }
    return "<table><thead><tr>{$head}</tr></thead><tbody>{$body}</tbody></table>";
}
