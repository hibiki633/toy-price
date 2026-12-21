App({
  globalData: {
    apiBaseUrl: 'http://127.0.0.1:3000/api/v1',
    devUserId: 'demo-user-001',
  },
  onLaunch() {
    // 后续接入 wx.login 换取真实 JWT 与用户身份
  },
});
