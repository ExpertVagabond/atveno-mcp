# Renders assets/demo.gif with https://github.com/charmbracelet/vhs
#   vhs assets/demo.tape
# Needs the server registered in Claude Code: claude mcp add atveno -- node "$PWD/dist/index.js"

Output assets/demo.gif

Set Shell "bash"
Set FontSize 16
Set Width 1400
Set Height 250
Set Padding 24
Set Theme "GitHub Dark"
Set TypingSpeed 28ms

Hide
# Silence an unrelated stderr warning from the recording machine's Claude config.
Type "alias claude='2>/dev/null claude'; export PS1='$ '; clear"
Enter
Show

Type `claude -p "What's the latest block on Atveno, its PoW difficulty, and the average block time over the last 50 blocks? Answer in 3 short plain-text lines." --allowedTools 'mcp__atveno__*'`
Sleep 600ms
Enter
Sleep 1500ms
# Cut the ~15 s wait for the answer; the README caption says the clip is sped up.
Hide
Sleep 28s
Show
Sleep 6s
