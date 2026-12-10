<script lang="ts">
  let { name, large = false }: { name: string; large?: boolean } = $props();
  const colors = ["moss", "stone", "sand", "cloud", "clay", "mist", "slate"];
  const tone = $derived(
    colors[
      Array.from(name).reduce((sum, letter) => sum + letter.charCodeAt(0), 0) %
        colors.length
    ],
  );
</script>

<span class:large class="avatar {tone}" aria-hidden="true">
  {name.slice(0, 2)}
</span>
