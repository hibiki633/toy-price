const TOKEN_KEY = 'toy_price_access_token';
const USER_KEY = 'toy_price_user';

export interface AuthUser {
  id: string;
  nickname: string | null;
  avatarUrl: string | null;
}

export function getAccessToken(): string {
  const token = wx.getStorageSync(TOKEN_KEY);
  return typeof token === 'string' ? token : '';
}

export function getStoredUser(): AuthUser | null {
  const user = wx.getStorageSync(USER_KEY) as AuthUser | '';
  return user && typeof user === 'object' ? user : null;
}

export function setAuthSession(accessToken: string, user: AuthUser): void {
  wx.setStorageSync(TOKEN_KEY, accessToken);
  wx.setStorageSync(USER_KEY, user);
}

export function clearAuth(): void {
  wx.removeStorageSync(TOKEN_KEY);
  wx.removeStorageSync(USER_KEY);
}
