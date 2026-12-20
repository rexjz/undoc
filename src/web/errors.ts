import type { Locale } from '../locale'

// Keep stable error details in stores and promises. Translate only when rendering.
const serverErrors = {
  'Invalid language': '界面语言无效',
  'Account changed': '登录账号已变更，请刷新页面',
  'Invalid email address': '请输入有效的邮箱地址',
  'Too many attempts. Try again in a minute.': '尝试次数过多，请在一分钟后重试',
  'Invalid email or password': '邮箱或密码不正确',
  'Password must contain 8 to 1024 characters': '密码长度应为 8 至 1024 个字符',
  'Registration code required or invalid': '请输入有效的邀请码',
  'Email is already registered': '此邮箱已注册，请直接登录',
  'Invalid space name': '请输入有效的空间名称，最多 120 个字符',
  'Cannot change space ownership': '无法修改空间所有者的权限',
  'Registered user not found': '未找到此邮箱对应的账号，请先注册',
  'Space not found': '空间不存在或你已失去访问权限',
  'Invalid attachment name': '附件名称无效，最多 200 个字符',
  'Empty attachment': '无法上传空附件',
  'Upload permission revoked': '已失去上传权限',
  'Request too large': '上传内容过大，单个附件上限为 10 MiB',
  'File exceeds 512 KiB': '文档大小不能超过 512 KiB',
  'Invalid path component or path too long': '文件路径无效或过长',
  'File version changed': '文件已存在或版本已更改，请检查文件路径',
  'A parent path is a file': '上级路径中存在同名文件',
  'Directory is not empty': '请先移除文件夹中的内容',
  'File not found': '未找到文档',
  'History changed. Refresh before restoring.': '版本历史已更新，请刷新后再恢复',
  'Finish the current conversation or review before switching or sending a new message.': '请先完成当前对话或审阅草稿',
  'Invalid conversation': '对话名称过长或无效',
  'Service unavailable': '服务暂不可用，请稍后重试',
  'Forbidden': '无权访问此内容',
  'Editor access required': '此操作需要编辑权限',
  'Owner access required': '此操作需要空间所有者权限',
  'Registration is closed': '注册暂未开放',
  'Sign in required': '请先登录',
  'Same-origin request required': '请从本站重新发起请求',
  'Invalid role': '成员权限无效',
  'Space removed. Storage cleanup queued for retry.': '空间已移除，系统将稍后重试清理存储。',
  'Invalid path': '路径无效',
  'Use an NFC-normalized relative path with forward slashes': '请使用规范化的相对路径，用 / 分隔文件夹',
  'Expected UTF-8 text without NUL bytes': '请输入不含空字符的 UTF-8 文本',
  'Document storage failed': '文档存储失败',
  'Document tree is too large': '文件目录过大',
  'Cannot change file type': '无法更改文件类型',
  'Commit not found': '未找到此版本',
  'Proposal already processed': '外部草稿已处理',
  'No pending changes': '没有待处理的修改',
  'Conversation not found': '找不到此对话',
  'Invalid or duplicate message': '消息无效或重复',
  'AI provider overloaded. Please retry later.': '模型服务繁忙，请稍后重试',
  'AI request failed. Check the model configuration or retry later.': '请求失败，请检查模型配置或稍后重试',
  'AI is disabled. Configure AI_MODEL and a Workers AI binding or an OpenAI-compatible URL and API key.': '助手未启用，请联系管理员配置模型服务',
  'Path reserved by another draft': '此路径已被另一份草稿占用',
  'Run is not awaiting approval': '此草稿已不在待审状态',
  'Pending review is too large': '待审草稿过大',
  'Network error': '网络连接失败，请检查网络后重试',
  'Request timed out.': '请求超时，请检查连接后重试。',
  'Save not confirmed. Nothing was sent. Check the document before trying again.': '未确认文档已保存，本次未发送。请检查文档后重试。',
  'Chat changed during save. Nothing was sent.': '保存期间对话已变化，本次未发送。',
  'Save the current document before continuing.': '请先处理当前文档的保存问题',
  'Wait for the attachment to finish uploading.': '请等待附件上传完成',
  'Connection lost. Please try again.': '连接已断开，请重试',
  'The space name does not match.': '空间名称不匹配',
  'Enter a space name.': '请输入空间名称',
  'Enter a valid relative path using / between folders.': '请输入有效的相对路径，使用 / 分隔文件夹',
}

export const loginErrors = {
  account: '当前浏览器已登录其他账号。请刷新页面，或在无痕窗口中登录。',
  cookie: '账号验证通过，但浏览器未保持登录。请允许本站使用 Cookie，或在系统浏览器中打开本站后登录。',
}

export function errorText(detail: string, locale: Locale) {
  if (detail === loginErrors.account) return locale === 'zh-CN' ? detail
    : 'Another account is signed in. Refresh the page or sign in from a private window.'
  if (detail === loginErrors.cookie) return locale === 'zh-CN' ? detail
    : 'Your credentials were verified, but your browser did not keep you signed in. Allow cookies for this site or open it in your system browser.'
  if (detail === 'WebSocket closed mid-stream') return locale === 'en'
    ? 'The connection was interrupted. Reconnect to check for a reply.'
    : '连接中断，请重新连接以查看回复。'
  const internal = /^internal error; reference = ([a-z0-9]{24})$/.exec(detail)
  if (internal) return locale === 'en'
    ? 'The server encountered an internal error. Please try again later. Reference ' + internal[1]
    : '服务器内部错误，请稍后重试。参考编号 ' + internal[1]
  if (Object.hasOwn(serverErrors, detail)) return locale === 'en' ? detail : serverErrors[detail as keyof typeof serverErrors]
  if (/^HTTP \d+$/.test(detail)) return (locale === 'en' ? 'Request failed' : '无法完成请求') + ' (' + detail + ')'
  const conflict = /^(File version changed|File changed during run|Parent directory was deleted): (.+)$/.exec(detail)
  if (conflict) return locale === 'en' ? detail : '文件或上级目录已更改：' + conflict[2]
  return locale === 'en' ? 'Something went wrong. Please try again.' : '操作失败，请重试'
}
