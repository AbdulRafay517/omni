// Workaround to capture Esc key on certain sites
var isOpen = false;
document.onkeyup = (e) => {
	if (e.key == "Escape" && isOpen) {
		chrome.runtime.sendMessage({request:"close-omni"})
	}
}

$(document).ready(() => {
	var actions = [];
	var isFiltered = false;

	// Append the omni into an isolated shadow root so page CSS can't reach it (and ours can't leak out)
	var host = document.createElement("div");
	host.id = "omni-host";
	var shadow = host.attachShadow({mode: "open"});
	document.documentElement.appendChild(host);
	// Keys typed in Omni must not reach the page: it sees target=#omni-host (not an <input>) and would fire its shortcuts.
	// ponytail: window/document capture-phase listeners still see the keys; unavoidable from a content script.
	["keydown", "keypress", "keyup"].forEach((type) => host.addEventListener(type, (e) => {
		if (type == "keydown") onKeyDown(e);
		if (type == "keyup") { onKeyUp(e); document.onkeyup && document.onkeyup(e); }
		e.stopPropagation();
	}));
	// ponytail: every Omni selector goes through the shadow root; jQuery can't bind events on a ShadowRoot, so delegation uses #omni-extension
	var $o = (selector) => $(shadow).find(selector);
	// Inline <style> (not <link>) so the closed state applies before first paint
	$.when($.get(chrome.runtime.getURL('/content.css')), $.get(chrome.runtime.getURL('/content.html'))).done((css, html) => {
		var data = html[0];
		$("<style>").text(css[0]).appendTo(shadow);
		$(data).appendTo(shadow);
		bindOmniEvents();

		// Get checkmark image for toast
		$o("#omni-extension-toast img").attr("src", chrome.runtime.getURL("assets/check.svg"));

		// Request actions from the background
		chrome.runtime.sendMessage({request:"get-actions"}, (response) => {
			actions = response.actions;
		});

		// New tab page workaround
		if (window.location.href == chrome.runtime.getURL("newtab.html")) {
			isOpen = true;
			$o("#omni-extension").removeClass("omni-closing");
			window.setTimeout(() => {
				$o("#omni-extension input").focus();
			}, 100);
		}
	});

	// Build one row with DOM APIs: titles, URLs and favicons come from pages, so they must never be parsed as HTML
	function buildRow(action, index, opts) {
		var el = (tag, cls, text) => {
			var node = document.createElement(tag);
			if (cls) node.className = cls;
			if (text != undefined) node.textContent = text;
			return node;
		};
		var row = el("div", opts.active ? "omni-item omni-item-active" : "omni-item");
		row.dataset.index = index;
		row.dataset.type = action.type;
		if (opts.url != undefined) row.dataset.url = opts.url;
		if (opts.hidden) row.style.display = "none";
		if (action.emoji) {
			row.append(el("span", "omni-emoji-action", action.emojiChar));
		} else {
			var globe = chrome.runtime.getURL("/assets/globe.svg");
			var img = el("img", "omni-icon");
			img.alt = "favicon";
			img.addEventListener("error", () => { if (img.src != globe) img.src = globe; });
			img.addEventListener("load", () => { if (img.naturalWidth + img.naturalHeight === 0) img.src = globe; });
			img.src = action.favIconUrl || globe;
			row.append(img);
		}
		var details = el("div", "omni-item-details");
		details.append(el("div", "omni-item-name", action.title), el("div", "omni-item-desc", opts.desc));
		row.append(details);
		if (action.keycheck) {
			var keys = el("div", "omni-keys");
			action.keys.forEach((key) => keys.append(el("span", "omni-shortcut", key)));
			row.append(keys);
		}
		var select = el("div", "omni-select", "Select ");
		select.append(el("span", "omni-shortcut", "⏎"));
		row.append(select);
		return row;
	}

	// Add actions to the omni
	function populateOmni() {
		$o("#omni-extension #omni-list").html("");
		var list = $o("#omni-extension #omni-list");
		actions.forEach((action, index) => {
			list.append(buildRow(action, index, {
				active: index == 0,
				hidden: action.action == "search" || action.action == "goto",
				desc: action.desc,
			}));
		})
		$o(".omni-extension #omni-results").text(actions.length+" results");
	}

	// Add filtered actions to the omni
	function populateOmniFilter(actions) {
		isFiltered = true;
		$o("#omni-extension #omni-list").html("");
		const renderRow = (index) => {
			const action = actions[index];
			return buildRow(action, index, {active: index == 0, desc: action.url, url: action.url});
		}
		actions.length && new VirtualizedList.default($o("#omni-extension #omni-list")[0], {
			height: 400,
			rowHeight: 60,
			rowCount: actions.length,
			renderRow,
			onMount: () => $o(".omni-extension #omni-results").html(actions.length+" results"),
		});
	}

	// Open the omni
	function openOmni() {
		// Show and focus synchronously so the very first keystroke lands in the input;
		// actions load in the background and the list catches up with whatever was typed.
		var input = $o("#omni-extension input");
		isOpen = true;
		input.val("");
		$("html, body").stop();
		$o("#omni-extension").removeClass("omni-closing");
		input.focus();
		focusLock.on(input.get(0));
		chrome.runtime.sendMessage({request:"get-actions"}, (response) => {
			if (!isOpen) return;
			actions = response.actions;
			populateOmni();
			if (input.val()) search.call(input.get(0), {keyCode: 0});
			input.focus();
		});
	}

	// Close the omni
	function closeOmni() {
		if (window.location.href == chrome.runtime.getURL("newtab.html")) {
			chrome.runtime.sendMessage({request:"restore-new-tab"});
		} else {
			isOpen = false;
			$o("#omni-extension").addClass("omni-closing");
		}
	}

	// Hover over an action in the omni
	function hoverItem() {
		$o(".omni-item-active").removeClass("omni-item-active");
		$(this).addClass("omni-item-active");
	}

	// Show a toast when an action has been performed
	function showToast(action) {
		$o("#omni-extension-toast span").text('"'+action.title+'" has been successfully performed');
		$o("#omni-extension-toast").addClass("omni-show-toast");
		setTimeout(() => {
			$o(".omni-show-toast").removeClass("omni-show-toast");
		}, 3000)
	}

	// Autocomplete commands. Since they all start with different letters, it can be the default behavior
	function checkShortHand(e, value) {
		var el = $o(".omni-extension input");
		if (e.keyCode != 8) {
			if (value == "/t") {
				el.val("/tabs ")
			} else if (value == "/b") {
				el.val("/bookmarks ")
			} else if (value == "/h") {
				el.val("/history ");
			} else if (value == "/r") {
				el.val("/remove ");
			} else if (value == "/a") {
				el.val("/actions ");
			}
		} else {
			if (value == "/tabs" || value == "/bookmarks" || value == "/actions" || value == "/remove" || value == "/history") {
				el.val("");
			}
		}
	}

	// Add protocol
	function addhttp(url) {
			if (!/^(?:f|ht)tps?\:\/\//.test(url)) {
					url = "http://" + url;
			}
			return url;
	}

	// Check if valid url
	function validURL(str) {
		var pattern = new RegExp('^(https?:\\/\\/)?'+ // protocol
			'((([a-z\\d]([a-z\\d-]*[a-z\\d])*)\\.)+[a-z]{2,}|'+ // domain name
			'((\\d{1,3}\\.){3}\\d{1,3}))'+ // OR ip (v4) address
			'(\\:\\d+)?(\\/[-a-z\\d%_.~+]*)*'+ // port and path
			'(\\?[;&a-z\\d%_.~+=-]*)?'+ // query string
			'(\\#[-a-z\\d_]*)?$','i'); // fragment locator
		return !!pattern.test(str);
	}

	// Search for an action in the omni
	function search(e) {
		if (e.keyCode == 37 || e.keyCode == 38 || e.keyCode == 39 || e.keyCode == 40 || e.keyCode == 13 || e.keyCode == 37) {
			return;
		}
		var value = $(this).val().toLowerCase();
		checkShortHand(e, value);
		value = $(this).val().toLowerCase();
		if (value.startsWith("/history")) {
			$o(".omni-item[data-index='"+actions.findIndex(x => x.action == "search")+"']").hide();
			$o(".omni-item[data-index='"+actions.findIndex(x => x.action == "goto")+"']").hide();
			var tempvalue = value.replace("/history ", "");
			var query = "";
			if (tempvalue != "/history") {
				query = value.replace("/history ", "");
			}
			chrome.runtime.sendMessage({request:"search-history", query:query}, (response) => {
				populateOmniFilter(response.history);
			});
		} else if (value.startsWith("/bookmarks")) {
			$o(".omni-item[data-index='"+actions.findIndex(x => x.action == "search")+"']").hide();
			$o(".omni-item[data-index='"+actions.findIndex(x => x.action == "goto")+"']").hide();
			var tempvalue = value.replace("/bookmarks ", "");
			if (tempvalue != "/bookmarks" && tempvalue != "") {
				var query = value.replace("/bookmarks ", "");
				chrome.runtime.sendMessage({request:"search-bookmarks", query:query}, (response) => {
					populateOmniFilter(response.bookmarks);
				});
			} else {
				populateOmniFilter(actions.filter(x => x.type == "bookmark"));
			}
		} else {
			if (isFiltered) {
				populateOmni();
				isFiltered = false;
			}
			$o(".omni-extension #omni-list .omni-item").filter(function(){
				if (value.startsWith("/tabs")) {
					$o(".omni-item[data-index='"+actions.findIndex(x => x.action == "search")+"']").hide();
					$o(".omni-item[data-index='"+actions.findIndex(x => x.action == "goto")+"']").hide();
					var tempvalue = value.replace("/tabs ", "");
					if (tempvalue == "/tabs") {
						$(this).toggle($(this).attr("data-type") == "tab");
					} else {
						tempvalue = value.replace("/tabs ", "");
						$(this).toggle(($(this).find(".omni-item-name").text().toLowerCase().indexOf(tempvalue) > -1 || $(this).find(".omni-item-desc").text().toLowerCase().indexOf(tempvalue) > -1) && $(this).attr("data-type") == "tab");
					}
				} else if (value.startsWith("/remove")) {
					$o(".omni-item[data-index='"+actions.findIndex(x => x.action == "search")+"']").hide();
					$o(".omni-item[data-index='"+actions.findIndex(x => x.action == "goto")+"']").hide();
					var tempvalue = value.replace("/remove ", "")
					if (tempvalue == "/remove") {
						$(this).toggle($(this).attr("data-type") == "bookmark" || $(this).attr("data-type") == "tab");
					} else {
						tempvalue = value.replace("/remove ", "");
						$(this).toggle(($(this).find(".omni-item-name").text().toLowerCase().indexOf(tempvalue) > -1 || $(this).find(".omni-item-desc").text().toLowerCase().indexOf(tempvalue) > -1) && ($(this).attr("data-type") == "bookmark" || $(this).attr("data-type") == "tab"));
					}
				} else if (value.startsWith("/actions")) {
					$o(".omni-item[data-index='"+actions.findIndex(x => x.action == "search")+"']").hide();
					$o(".omni-item[data-index='"+actions.findIndex(x => x.action == "goto")+"']").hide();
					var tempvalue = value.replace("/actions ", "")
					if (tempvalue == "/actions") {
						$(this).toggle($(this).attr("data-type") == "action");
					} else {
						tempvalue = value.replace("/actions ", "");
						$(this).toggle(($(this).find(".omni-item-name").text().toLowerCase().indexOf(tempvalue) > -1 || $(this).find(".omni-item-desc").text().toLowerCase().indexOf(tempvalue) > -1) && $(this).attr("data-type") == "action");
					}
				} else {
					$(this).toggle($(this).find(".omni-item-name").text().toLowerCase().indexOf(value) > -1 || $(this).find(".omni-item-desc").text().toLowerCase().indexOf(value) > -1);
					if (value == "") {
						$o(".omni-item[data-index='"+actions.findIndex(x => x.action == "search")+"']").hide();
						$o(".omni-item[data-index='"+actions.findIndex(x => x.action == "goto")+"']").hide();
					} else if (!validURL(value)) {
						$o(".omni-item[data-index='"+actions.findIndex(x => x.action == "search")+"']").show();
						$o(".omni-item[data-index='"+actions.findIndex(x => x.action == "goto")+"']").hide();
						$o(".omni-item[data-index='"+actions.findIndex(x => x.action == "search")+"'] .omni-item-name").text('"'+value+'"');
					} else {
						$o(".omni-item[data-index='"+actions.findIndex(x => x.action == "search")+"']").hide();
						$o(".omni-item[data-index='"+actions.findIndex(x => x.action == "goto")+"']").show();
						$o(".omni-item[data-index='"+actions.findIndex(x => x.action == "goto")+"'] .omni-item-name").text(value);
					}
				}
			});
		}
		
		$o(".omni-extension #omni-results").html($o("#omni-extension #omni-list .omni-item:visible").length+" results");
		$o(".omni-item-active").removeClass("omni-item-active");
		$o(".omni-extension #omni-list .omni-item:visible").first().addClass("omni-item-active");
	}

	// Handle actions from the omni
	function handleAction(e) {
		var action = actions[$o(".omni-item-active").attr("data-index")];
		closeOmni();
		if ($o(".omni-extension input").val().toLowerCase().startsWith("/remove")) {
			chrome.runtime.sendMessage({request:"remove", type:action.type, action:action});
		} else if ($o(".omni-extension input").val().toLowerCase().startsWith("/history")) {
			if (e.ctrlKey || e.metaKey) {
				window.open($o(".omni-item-active").attr("data-url"));
			} else {
				window.open($o(".omni-item-active").attr("data-url"), "_self");
			}
		} else if ($o(".omni-extension input").val().toLowerCase().startsWith("/bookmarks")) {
			if (e.ctrlKey || e.metaKey) {
				window.open($o(".omni-item-active").attr("data-url"));
			} else {
				window.open($o(".omni-item-active").attr("data-url"), "_self");
			}
		} else {
			chrome.runtime.sendMessage({request:action.action, tab:action, query:$o(".omni-extension input").val()});
			switch (action.action) {
				case "bookmark":
					if (e.ctrlKey || e.metaKey) {
						window.open(action.url);
					} else {
						window.open(action.url, "_self");
					}
					break;
				case "scroll-bottom":
					window.scrollTo(0,document.body.scrollHeight);
					showToast(action);
					break;
				case "scroll-top":
					window.scrollTo(0,0);
					break;
				case "navigation":
					if (e.ctrlKey || e.metaKey) {
						window.open(action.url);
					} else {
						window.open(action.url, "_self");
					}
					break;
				case "fullscreen":
					var elem = document.documentElement;
					elem.requestFullscreen();
					break;
				case "new-tab":
					window.open("");
					break;
				case "email":
					window.open("mailto:");
					break;
				case "url":
					if (e.ctrlKey || e.metaKey) {
						window.open(action.url);
					} else {
						window.open(action.url, "_self");
					}
					break;
				case "goto":
					if (e.ctrlKey || e.metaKey) {
						window.open(addhttp($o(".omni-extension input").val()));
					} else {
						window.open(addhttp($o(".omni-extension input").val()), "_self");
					}
					break;
				case "print":
					window.print();
					break;
				case "remove-all":
				case "remove-history":
				case "remove-cookies":
				case "remove-cache":
				case "remove-local-storage":
				case "remove-passwords":
					showToast(action);
					break;
			}
		}

		// Fetch actions again
		chrome.runtime.sendMessage({request:"get-actions"}, (response) => {
			actions = response.actions;
			populateOmni();
		});
	}

	// Customize the shortcut to open the Omni box
	function openShortcuts() {
		chrome.runtime.sendMessage({request:"extensions/shortcuts"});
	}


	// Check which keys are down
	var down = [];

	function onKeyDown(e) {
		down[e.keyCode] = true;
		if (down[38]) {
			// Up key
			if ($o(".omni-item-active").prevAll("div").not(":hidden").first().length) {
				var previous = $o(".omni-item-active").prevAll("div").not(":hidden").first();
				$o(".omni-item-active").removeClass("omni-item-active");
				previous.addClass("omni-item-active");
				previous[0].scrollIntoView({block:"nearest", inline:"nearest"});
			}
		} else if (down[40]) {
			// Down key
			if ($o(".omni-item-active").nextAll("div").not(":hidden").first().length) {
				var next = $o(".omni-item-active").nextAll("div").not(":hidden").first();
				$o(".omni-item-active").removeClass("omni-item-active");
				next.addClass("omni-item-active");
				next[0].scrollIntoView({block:"nearest", inline:"nearest"});
			}
		} else if (down[27] && isOpen) {
			// Esc key
			closeOmni();
		} else if (down[13] && isOpen) {
			// Enter key
			handleAction(e);
		}
	}
	function onKeyUp(e) {
		if (down[18] && down[16] && down[80]) {
			if (actions.find(x => x.action == "pin") != undefined) {
				chrome.runtime.sendMessage({request:"pin-tab"});
			} else {
				chrome.runtime.sendMessage({request:"unpin-tab"});
			}
			chrome.runtime.sendMessage({request:"get-actions"}, (response) => {
				actions = response.actions;
				populateOmni();
			});
		} else if (down[18] && down[16] && down[77]) {
			if (actions.find(x => x.action == "mute") != undefined) {
				chrome.runtime.sendMessage({request:"mute-tab"});
			} else {
				chrome.runtime.sendMessage({request:"unmute-tab"});
			}
			chrome.runtime.sendMessage({request:"get-actions"}, (response) => {
				actions = response.actions;
				populateOmni();
			});
		} else if (down[18] && down[16] && down[67]) {
			window.open("mailto:");
		}

		down = [];
	}
	$(document).keydown(onKeyDown).keyup(onKeyUp);

	// Recieve messages from background
	chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
		if (message.request == "open-omni") {
			if (isOpen) {
				closeOmni();
			} else {
				openOmni();
			}
		} else if (message.request == "close-omni") {
			closeOmni();
		}
	});

	$(document).on("click", "#open-page-omni-extension-thing", openShortcuts);

	function bindOmniEvents() {
		var $root = $o("#omni-extension");
		$root.on("mouseover", ".omni-item:not(.omni-item-active)", hoverItem);
		$root.on("keyup", "input", search);
		$root.on("click", ".omni-item-active", handleAction);
		$root.on("click", "#omni-overlay", closeOmni);
	}
});
