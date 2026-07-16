<#--
  ARENA login (prod): social-only. The username/password form is not rendered —
  Google/GitHub are the only sign-in options shown, and email registration is
  disabled on the realm.

  NOTE: password auth stays ENABLED in the realm's browser flow on purpose —
  disabling it in the flow also drops the social providers (they share the
  flow). So this is a UI-level social-only: the form simply isn't drawn here.

  For local development we point the realm at the `arena-local` theme, which
  extends this one and re-adds the password form so you can sign in as the
  seed admin to test the rest of the app.

  Based on keycloak.v2's login.ftl. The stock template gates social providers
  on `realm.password`; we render them unconditionally instead.
-->
<#import "template.ftl" as layout>
<#import "social-providers.ftl" as identityProviders>
<@layout.registrationLayout displayMessage=true displayInfo=false; section>
    <#if section = "header">
        ${msg("loginAccountTitle")}
    <#elseif section = "form">
        <#if social.providers?? && social.providers?has_content>
            <@identityProviders.show social=social/>
        </#if>
    </#if>
</@layout.registrationLayout>
