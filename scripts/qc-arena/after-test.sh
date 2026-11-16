#!/usr/bin/env bash
# When the altar-template test writes its report: strict off (user's ask), Flow pace back to the default, a Telegram note.
cd /c/Users/APC/Desktop/creative-tool
L=docs/qc-arena/template2-drive.log
until grep -q "report written" $L; do sleep 60; done
npx tsx --env-file=.env.local -e "import('./lib/settings/autoFix').then(m=>{const s=m.saveAutoFixSettings({strict:false});console.log('strict',s.strict);process.exit(0)})"
npx tsx --env-file=.env.local scripts/qc-arena/flow-pace.ts --default
npx tsx --env-file=.env.local scripts/qc-arena/tg-say.ts "⚙️ Test xong: đã tắt strict (auto-fix chỉ sửa lỗi nặng) và trả nhịp Flow về mặc định 20 giây · 30/giờ · 300/ngày."
