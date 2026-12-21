import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString } from 'class-validator';

export class WechatLoginDto {
  @ApiProperty({ description: '微信小程序 wx.login() 返回的临时登录凭证 code' })
  @IsString()
  @IsNotEmpty()
  code: string;
}
