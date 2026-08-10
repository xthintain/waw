// Q13: Conventional Commits 提交信息规范
module.exports = {
  extends: ['@commitlint/config-conventional'],
  rules: {
    'subject-max-length': [2, 'always', 72],
    'body-max-line-length': [0],
  },
}
