// CloudFront Functions で動かす（dojo-stack.ts）。画面のURLを、S3 に置いた HTML の名前に直す。
// 例: /p/static-site → /p/static-site.html。S3 は、URLと同じ名前のファイルしか返せないため。
// 画面の確認（.claude/skills/verify/verify.mjs）も、同じファイルを読んで動かす
function handler(event) {
  var request = event.request;
  var path = request.uri.replace(/\/+$/, '');
  if (path === '') {
    request.uri = '/index.html';
  } else if (path.startsWith('/my/')) {
    // 自分のお題は、どれも同じ HTML。中身は開いてから、ブラウザかアカウントから読む
    request.uri = '/my.html';
  } else if (!path.split('/').pop().includes('.')) {
    request.uri = path + '.html';
  }
  return request;
}
