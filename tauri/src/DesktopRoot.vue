<script setup lang="ts">
import { defineAsyncComponent } from "vue";
import FactorSignIn from "./FactorSignIn.vue";
import WindowControls from "./WindowControls.vue";
import { useFactorLogin } from "./factor-auth";

const App = defineAsyncComponent(() => import("./App.vue"));
const {
  account,
  options,
  providers,
  busy,
  loading,
  error,
  message,
  boot,
  credentials,
  social,
  cancel,
  logout,
} = useFactorLogin();
</script>
<template>
  <App
    v-if="account"
    :key="account.generation"
    :account="account"
    :logging-out="busy === 'logout'"
    :logout-error="error"
    @logout="logout"
  />
  <template v-else>
    <header class="signin-caption" data-tauri-drag-region>
      <WindowControls @failure="error = $event" />
    </header>
    <FactorSignIn
      :providers="providers"
      :email-enabled="options.emailEnabled"
      :signup-enabled="options.signupEnabled"
      :loading="loading"
      :busy="busy"
      :message="message"
      :error="error"
      @credentials="credentials"
      @social="social"
      @cancel="cancel"
      @retry="boot"
    />
  </template>
</template>
<style scoped>
.signin-caption {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  height: 44px;
  background: #fff;
  user-select: none;
}
</style>
