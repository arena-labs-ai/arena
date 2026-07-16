#!/bin/bash
# ARENA spawn cast — OWASP Top 10, blue schema, pipelined verification
#
# This is the script that gets *recorded*, not the renderer. Regenerate docs/demo.svg with:
#
#   asciinema rec demo.cast -c "bash docs/assets/record-demo.sh" --overwrite   # asciinema 2.4.0 (native v2)
#   svg-term --in demo.cast --out docs/demo.svg --window --width 92 --height 30
#
# Pin asciinema 2.4.0: the v3 format's v3->v2 convert corrupts the \r progress
# bars and drops truecolor backgrounds. See docs/assets/README.md for the rest.
stty rows 30 columns 92 2>/dev/null || true
BLU=$'\e[38;2;91;140;255m'; BL2=$'\e[38;2;136;169;255m'; GRN=$'\e[38;2;126;224;129m'
TXT=$'\e[38;2;232;235;242m'; MUT=$'\e[38;2;147;157;178m'; MU2=$'\e[38;2;107;116;136m'; R=$'\e[0m'
FR="⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏"
sp() { local label="$1" i f; for i in $(seq 0 13); do f="${FR:$((i%10)):1}"
  printf "\r%s%s%s  %s" "$BLU" "$f" "$R" "$label"; sleep 0.08; done; }

sleep 0.5
printf "%s❯%s " "$BLU" "$R"
cmd="arena spawn specs/owasp-top-10.yaml"
for ((i=0; i<${#cmd}; i++)); do printf "%s%s%s" "$TXT" "${cmd:$i:1}" "$R"; sleep 0.034; done
printf "\n\n"; sleep 0.5

printf "%s◆ ARENA%s   %sowasp-top-10 · flask+react · postgres%s\n" "$BLU" "$R" "$MU2" "$R"; sleep 0.3
sp "${TXT}planner${R}    ${MU2}reading spec · drafting features${R}"
printf "\r%s✓%s  %splanner%s    %s10 features across 4 stages%s        \n" "$GRN" "$R" "$TXT" "$R" "$MUT" "$R"; sleep 0.2
sp "${TXT}skeleton${R}   ${MU2}scaffolding · docker build${R}"
printf "\r%s✓%s  %sskeleton%s   %simage built · boots healthy%s        \n\n" "$GRN" "$R" "$TXT" "$R" "$MUT" "$R"; sleep 0.3

# ---- feature loop: OWASP Top 10 scope — one real vuln per app category, app order ----
cats=(sql-injection dom-based-xss default-credentials idor csrf cloud-storage account-enumeration weak-encryption process-timing-race graphql)
N=10
printf "%sfeature loop%s  %simplement + verify · OWASP Top 10 scope%s\n" "$TXT" "$R" "$MUT" "$R"; sleep 0.15
for ((i=0;i<N;i++)); do printf "\n"; done
for ((t=0;t<15;t++)); do
  printf "\033[%dA" "$N"; f="${FR:$((t%10)):1}"
  for ((i=0;i<N;i++)); do
    nm=$(printf '%-20s' "${cats[i]}"); s=$i
    if   (( t < s ));   then printf "\r\033[K  %s○%s %s%s%s  %squeued%s\n"    "$MU2" "$R" "$MUT" "$nm" "$R" "$MU2" "$R"
    elif (( t < s+2 )); then printf "\r\033[K  %s%s%s %s%s%s  %sbuilding%s\n"  "$BLU" "$f" "$R" "$TXT" "$nm" "$R" "$MU2" "$R"
    elif (( t < s+4 )); then printf "\r\033[K  %s%s%s %s%s%s  %sverifying%s\n" "$BLU" "$f" "$R" "$TXT" "$nm" "$R" "$BL2" "$R"
    else                     printf "\r\033[K  %s✓%s %s%s%s  %sverified%s\n"   "$GRN" "$R" "$TXT" "$nm" "$R" "$GRN" "$R"
    fi
  done
  sleep 0.32
done
sleep 0.2
printf "  %s↳%s %s10/10 exploits replayed live · all verified%s\n\n" "$BLU" "$R" "$MUT" "$R"; sleep 0.4

sp "${TXT}sanity${R}     ${MU2}end-to-end boot + health${R}"
printf "\r%s✓%s  %ssanity%s     %sall green · manifest written%s        \n" "$GRN" "$R" "$TXT" "$R" "$MUT" "$R"; sleep 0.2
printf "%s✓%s  %simage%s      %sarena-lab:owasp-top-10-a3f9 · 486 MB%s\n" "$GRN" "$R" "$TXT" "$R" "$MUT" "$R"; sleep 0.3
sp "${TXT}deploy${R}     ${MU2}pushing image → arena server${R}"
printf "\r%s✓%s  %sdeploy%s     %scontainer live · health 200%s        \n\n" "$GRN" "$R" "$TXT" "$R" "$MUT" "$R"; sleep 0.4

printf "%s✔ lab live%s   →   %shttps://owasp-top-10-a3f9.arena.run%s\n" "$GRN" "$R" "$BL2" "$R"; sleep 0.15
printf "  %s10 vulns · OWASP Top 10 · all exploits verified · ready to attack%s\n\n" "$MU2" "$R"; sleep 0.25
printf "%s❯%s " "$BLU" "$R"
for i in $(seq 1 10); do printf '\033[?25l'; sleep 0.53; printf '\033[?25h'; sleep 0.53; done
