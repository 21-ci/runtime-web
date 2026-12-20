// The tab title is "<page> · <scope> · <product>". The branding effect owns the product name and the
// shell owns the page parts; whichever changes last rewrites the title from both.
let product = "";
let parts: string[] = [];

function apply() {
  document.title = [...parts, product].filter(Boolean).join(" · ");
}

export function setProductTitle(name: string) {
  product = name;
  apply();
}

export function setPageTitle(next: string[]) {
  parts = next;
  apply();
}
