<script setup lang="ts">
/**
 * 登录 / 注册弹窗（Naive UI 版）。
 *
 * 所有网络与校验逻辑仍在 legacy 的 submitAuth（api/auth.php + CSRF + 登录 token +
 * 极验验证码 + 成功后 reload），本组件只提供 Naive UI 的表单外观与即时校验提示。
 */
import { computed } from 'vue'
import { NAlert, NButton, NCard, NForm, NFormItem, NIcon, NInput } from 'naive-ui'
import { Close } from '@vicons/ionicons5'
import {
  authError,
  authMode,
  authNeedCaptcha,
  authShow,
  authSubmitting,
  authValues,
  closeAuth,
  submitAuth,
  switchAuthMode,
} from './auth'
const show = computed(() => authShow.value)
const error = computed(() => authError.value)
const submitting = computed(() => authSubmitting.value)
const isLogin = computed(() => authMode.value === 'login')

function onSubmit() {
  void submitAuth()
}

function onClose() {
  if (submitting.value) return
  closeAuth()
}
</script>

<template>
  <div v-if="show" class="mp-mdl-mask" @click.self="onClose">
    <div class="mp-mdl-panel" style="--mp-mdl-w: 420px">
      <n-card :bordered="false" size="small" role="dialog" aria-label="登录注册">
        <template #header>
          <div class="mp-mdl-head">
            <span class="mp-mdl-title">{{ isLogin ? '登录' : '注册' }}</span>
            <n-button quaternary circle size="small" :disabled="submitting" title="关闭" @click="onClose">
              <n-icon :size="18" :component="Close" />
            </n-button>
          </div>
        </template>

        <n-form label-placement="top" size="medium" @submit.prevent="onSubmit">
          <n-form-item :label="isLogin ? '用户名 / 邮箱' : '用户名'">
            <n-input
              v-model:value="authValues.id"
              :placeholder="isLogin ? '请输入用户名或邮箱' : '请输入用户名'"
              :disabled="submitting"
              autofocus
              @keydown.enter.prevent="onSubmit"
            />
          </n-form-item>

          <n-form-item v-if="!isLogin" label="邮箱">
            <n-input
              v-model:value="authValues.email"
              placeholder="用于找回与接收通知"
              :disabled="submitting"
              @keydown.enter.prevent="onSubmit"
            />
          </n-form-item>

          <n-form-item label="密码">
            <n-input
              v-model:value="authValues.pass"
              type="password"
              show-password-on="click"
              :placeholder="isLogin ? '请输入密码' : '6-18位，含大写+小写+数字+特殊符号'"
              :disabled="submitting"
              @keydown.enter.prevent="onSubmit"
            />
          </n-form-item>

          <!-- 极验容器：legacy initGeetestCaptcha 会 appendTo('#geetest-box') -->
          <div v-if="!isLogin && authNeedCaptcha" id="geetest-box" class="mp-geetest"></div>

          <n-alert v-if="error" type="error" :bordered="false" class="mp-auth-error">
            {{ error }}
          </n-alert>
        </n-form>

        <template #footer>
          <div class="mp-auth-foot">
            <n-button text type="primary" :disabled="submitting" @click="switchAuthMode">
              {{ isLogin ? '还没有账号？去注册' : '已有账号？去登录' }}
            </n-button>
            <div class="mp-auth-actions">
              <n-button :disabled="submitting" @click="onClose">取消</n-button>
              <n-button type="primary" :loading="submitting" @click="onSubmit">
                {{ isLogin ? '登录' : '注册' }}
              </n-button>
            </div>
          </div>
        </template>
      </n-card>
    </div>
  </div>
</template>

<style scoped>
.mp-geetest {
  min-height: 44px;
  margin-bottom: 8px;
}

.mp-auth-error {
  margin-top: 4px;
}

.mp-auth-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.mp-auth-actions {
  display: flex;
  gap: 8px;
}
</style>