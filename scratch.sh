V="node .claude/skills/verify/verify.mjs"
W=apps/web/src
sub() { node -e 'const fs=require("fs");const [f,a,b]=process.argv.slice(1);const s=fs.readFileSync(f,"utf8");if(!s.includes(a))throw new Error("no match: "+a);fs.writeFileSync(f,s.replace(a,()=>b))' "$@"; }
nproc
case $1 in
  ok) time $V --shots; fc-list :lang=ja | wc -l
      for f in /tmp/diagram-drill-verify/*.jpg; do echo "@@$(basename $f) $(base64 -w0 $f)"; done;;
  speed) time $V --speed; $V --speed;;
  all) for p in $(grep -oP "^    id: '\K[^']+" packages/shared/src/problems.ts); do $V --problem $p > /tmp/$p.log 2>&1 || echo "FAIL $p"; grep -E "■|NG|Error|すべて" /tmp/$p.log; done;;
  place) sub $W/components/Editor.tsx "update({ ...diagram, nodes: [...diagram.nodes, node] });" "";;
  connect) sub $W/components/Editor.tsx "if (target && !dup)" "if (target && dup)";;
  touch) sub $W/styles.css "height: 560px; touch-action: none;" "height: 560px;";;
  cover) sub $W/styles.css ".actions .primary { flex: 1 0 100%; }" ".actions .primary { flex: 1 0 100%; } .credits { position: fixed; inset: 40% 0 0 0; }";;
  result) sub $W/components/Practice.tsx "resultRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })" "undefined";;
  crash) sub $W/components/Practice.tsx "{r.hint && <span className=\"hint\">{r.hint}</span>}" "{<span className=\"hint\">{r.hint!.slice(0)}</span>}";;
  wide) sub $W/styles.css ".list-head { display: grid;" ".list-head { width: 500px; display: grid;";;
  score) sub $W/components/Practice.tsx "<b>{result.score}</b>" "<b>{Math.min(result.score, 99)}</b>";;
  slow) sub $W/components/Practice.tsx "setResult(scoreDiagram(diagram, problem.checks));" "await new Promise((r) => setTimeout(r, 1500)); setResult(scoreDiagram(diagram, problem.checks));"; $V --speed;;
esac
case $1 in ok|speed|all|slow) ;; *) $V; echo "exit $?";; esac
